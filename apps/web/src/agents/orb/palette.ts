import { agentPalettes, paletteOfFace } from "@grasp-os/shared/agents";
import type { AgentPalette } from "@grasp-os/shared/agents";

// Every agent is drawn as the Orb (agent-orb.tsx), in one colour of its
// own. Its palette is kept in the agent's `face`, as `orb-<palette>`
// (packages/shared). A new agent's palette is drawn from its name while it
// is being made (it has no ID yet), then kept, so a rename never changes
// it. A face kept from before the Orb that names no palette is drawn
// colourless, and the agent's page asks for its colours again: nothing
// picks one for it. A new agent's palette is never evergreen, the first
// agent's, nor moon's slate, which is too near the grey an Orb sleeps in.

export { agentPalettes, faceOf } from "@grasp-os/shared/agents";
export type { AgentPalette } from "@grasp-os/shared/agents";

/**
 * The colour each palette's Orb is drawn in (the Orb takes `#RRGGBB`): the
 * hue of the Grasp colour it came from, at the lightness of the Orb's own
 * jade, so each reads as clearly on the page. Evergreen is the Orb kit's
 * jade; meadow the brand's lime; ember and amber the Brain's heat and glow;
 * ocean Damsko's info; moon the Orb kit's own slate, bluer and darker than
 * its sleeping grey; dusk Damsko's lavender; sage between its success and
 * the brand's sea; clay its destructive's rose.
 */
export const orbColours: Record<AgentPalette, `#${string}`> = {
  evergreen: "#36BD7F",
  meadow: "#99CA50",
  ember: "#ED6B42",
  amber: "#EFB146",
  ocean: "#5296DF",
  moon: "#838CA5",
  dusk: "#957ED6",
  sage: "#4EBCB6",
  clay: "#C1727C",
};

/** Stephen's palette, the first agent's as Grasp ships it: the Orb's own jade. */
export const stephensPalette: AgentPalette = "evergreen";

/** The palettes a new agent is given from its name: neither Stephen's evergreen nor moon's slate. */
const newPalettes = agentPalettes.filter(
  (palette) => palette !== "evergreen" && palette !== "moon"
);

/** A steady number for a seed. */
const hashOf = (seed: string): number => {
  let hash = 7;
  for (const letter of seed) {
    hash = (hash * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  return hash;
};

/**
 * The palette a seed keeps (an agent's name while it is made, or its ID),
 * the same every time. Pick once from the name, store it, pass it from then
 * on: the colour shown while an agent is set up is the colour it keeps.
 */
export const paletteFrom = (seed: string): AgentPalette =>
  newPalettes[hashOf(seed) % newPalettes.length] ?? "meadow";

/** The palette an agent's `face` keeps; undefined where it keeps none, to be picked again. */
export const paletteOf = ({
  face,
}: {
  face: string;
}): AgentPalette | undefined => paletteOfFace(face);
