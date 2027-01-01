import { lights } from "../interview/stage/feels.ts";
import type { Light } from "../interview/stage/feels.ts";

// Each team in the setup has a colour of its own, out of the light Stephen
// gives: in the bar that shows who came in, and on the boxes of who takes
// part.

const colours = [
  lights.calm,
  lights.happy,
  lights.curious,
  lights.proud,
  lights.surprised,
  lights.shy,
] as const;

/** The colours of the team at `place`, turned round where there are more teams than colours. */
export const teamLight = (
  place: number
): { bright: Light[1]; full: Light[2]; deep: Light[3] } => {
  const light = colours[place % colours.length] ?? lights.calm;
  return { bright: light[1], full: light[2], deep: light[3] };
};
