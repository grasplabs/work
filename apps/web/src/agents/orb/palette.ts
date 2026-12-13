import { firstAgentId } from "@grasp-os/shared/agents";

// Every agent is drawn as the Orb (agent-orb.tsx), in one colour of its
// own. Its palette is kept in the agent's `face`, which core already holds
// for it (any `^[a-z][a-z0-9-]{0,39}$`), as `orb-<palette>`, so a colour
// needs nothing new from core. A new agent's palette is drawn from its
// name while it is being made (it has no ID yet), then kept; a face that
// names no palette (the faces of the figures the Orb replaced among them)
// takes one from the agent's ID, so a rename never changes its colour.
// Stephen, the company's first agent, is always the Orb's own jade. A new
// agent's palette is never his evergreen, nor moon's slate, which is too
// near the grey an Orb sleeps in.

/** The palettes an agent can have, by name. Evergreen is Stephen's own. */
export const agentPalettes = [
  "evergreen",
  "meadow",
  "ember",
  "amber",
  "ocean",
  "moon",
  "dusk",
  "sage",
  "clay",
] as const;

export type AgentPalette = (typeof agentPalettes)[number];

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

/** Stephen's palette: the Orb's own jade. */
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

const facePattern = /^orb-(?<palette>[a-z]+)$/u;

/** The palette an agent's `face` keeps; Stephen's own for the first agent, one from its ID where it keeps none. */
export const paletteOf = ({
  id,
  face,
}: {
  id: string;
  face: string;
}): AgentPalette => {
  if (id === firstAgentId) {
    return stephensPalette;
  }
  const kept = facePattern.exec(face)?.groups?.palette;
  return agentPalettes.find((each) => each === kept) ?? paletteFrom(id);
};

/** The `face` core keeps for a palette. */
export const faceOf = (palette: AgentPalette): string => `orb-${palette}`;
