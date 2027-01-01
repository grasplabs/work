/** What there is to know of its head by itself. */
export function headOf(name: string): {
  size: number;
  centre: number;
  room: number;
  /** On the stage: how large it is with what grows on it, and where its middle is, up and to the front. */
  view: { size: number; middle: number; deep: number };
};
