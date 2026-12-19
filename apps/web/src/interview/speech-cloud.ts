/** Draw the tail as part of the same stroked outline, right up to his side. */
export const outline = (
  w: number,
  h: number,
  direction: "right" | { side: number; phone: boolean }
) => {
  const right = direction === "right";
  // Turn the same desktop tail towards the orb, centring its base on
  // the short edge with room for both corners even on a single line.
  const { side, phone } = right ? { side: 22, phone: false } : direction;
  const mid = w / 2;
  const center = right ? mid - side * 0.86 : mid;
  const tip = center + (phone ? 2 : side * 0.56);
  const base = center + (phone ? 26 : side * 0.86);
  const len = phone ? 18 : 9 + side * 0.27;
  const halfBase = phone ? 20 : 17;
  const b = right ? Math.min(halfBase, w / 4) : halfBase;
  const bend = tip + (base - tip) * 0.34;
  const e = Math.min((phone ? 24 : 13) * 1.28, right ? mid - b : mid, h / 2);
  const c = e * 0.34;
  const tail =
    side === 0
      ? ""
      : `H${base - b}C${base - b * 0.36} 0 ${bend - 4.5} ${-len * 0.52} ${tip - 2.1} ${1.8 - len}Q${tip} ${-len - 1.2} ${tip + 2.1} ${1.8 - len}C${bend + 4.5} ${-len * 0.52} ${base + b * 0.36} 0 ${base + b} 0`;
  return {
    origin: `${tip}px ${-len}px`,
    path: `M${e} 0${tail}H${w - e}C${w - c} 0 ${w} ${c} ${w} ${e}V${h - e}C${w} ${h - c} ${w - c} ${h} ${w - e} ${h}H${e}C${c} ${h} 0 ${h - c} 0 ${h - e}V${e}C0 ${c} ${c} 0 ${e} 0Z`,
  };
};
