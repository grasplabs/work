/**
 * Draw the tail as part of the same stroked outline, right up to his side. With him beside the
 * cloud, `beside` is how far along that edge he is.
 */
export const outline = (
  w: number,
  h: number,
  direction: { beside: number } | { side: number; phone: boolean }
) => {
  const right = "beside" in direction;
  // Turn the same desktop tail towards the orb, centring its base on him
  // with room for both corners even on a single line.
  const { side, phone } = right ? { side: 22, phone: false } : direction;
  const mid = right ? direction.beside : w / 2;
  const center = right ? mid - side * 0.86 : mid;
  const tip = center + (phone ? 2 : side * 0.56);
  const base = center + (phone ? 26 : side * 0.86);
  const len = phone ? 18 : 9 + side * 0.27;
  const halfBase = phone ? 20 : 17;
  const b = right ? Math.min(halfBase, w / 4) : halfBase;
  const bend = tip + (base - tip) * 0.34;
  const e = Math.min(
    (phone ? 24 : 13) * 1.28,
    right ? Math.min(mid, w - mid) - b : mid,
    h / 2
  );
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

/**
 * His words in the cloud as he says them: every word already stands in its place, unseen, and its
 * ink comes in from `at` ms on, at the pace of speech. Returns the animations and when he is done.
 */
export const inkWords = (cloud: HTMLElement, at: number) => {
  let now = at;
  const animations = Array.from(
    cloud.querySelectorAll<HTMLElement>("[data-word]"),
    (word, index) => {
      const text = word.textContent;
      // A breath before what stands under his first words.
      if (
        index > 0 &&
        word.closest("h1") === null &&
        word.parentElement?.previousElementSibling === null
      ) {
        now += 290;
      }
      const animation = word.animate(
        [
          {
            opacity: 0,
            transform: "translateY(.26em)",
            filter: "blur(2.5px)",
          },
          { opacity: 1, transform: "none", filter: "none" },
        ],
        {
          delay: now,
          duration: 300,
          easing: "cubic-bezier(.22,1,.36,1)",
          fill: "backwards",
        }
      );
      const wait = /[,—]$/u.test(text)
        ? 115
        : 30 + Math.min(28, text.length * 3);
      const last = word.parentElement?.nextElementSibling === null;
      const pause = /[.?!]$/u.test(text) && text !== "(max." ? 190 : wait;
      now += last ? 50 : pause;
      return animation;
    }
  );
  return { animations, until: now };
};
