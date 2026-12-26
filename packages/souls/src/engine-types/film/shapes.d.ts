/** What a Soul of this name is made of. */
export function formOf(name: string): {
  build: {
    /** Where its head sits on it. */
    seat: readonly [number, number, number];
    /** How high it hangs over the floor, and how large it is. */
    hover?: number;
    size?: number;
    arms: {
      upper: number;
      fore: number;
      hand: number;
      shoulder: readonly [number, number, number];
    };
  };
  /** Its head: half as wide, as high and as deep. */
  skull: { half: readonly [number, number, number] };
};
