import type { IconData } from "@grasp-os/ui/lib/icons";

/**
 * An agent in a list, as a line icon: the Orb with two eyes, smiling (the
 * Orb kit's Smiling outline, its two paths on the 24 grid). Grasp's own
 * drawing, not Damsko's: drawn by Damsko's `Icon` as any drawing is, at its
 * holder's size and stroke.
 */
export const orbIcon: IconData = [
  [
    "path",
    {
      d: "M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20Z",
      strokeLinejoin: "round",
      key: "0",
    },
  ],
  [
    "path",
    {
      d: "M6.5 12.37C6.39 10.07 9.23 9.63 9.83 11.85M12.94 11.35C12.83 9.05 15.67 8.61 16.27 10.83",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      key: "1",
    },
  ],
];
