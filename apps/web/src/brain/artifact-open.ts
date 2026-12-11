import { useMatches } from "@tanstack/react-router";

// Whether a Brain page has a file open in the Artifact workspace, read
// from the address, for the Brain's layout to give it the whole card.

/**
 * Whether a file is open in the Artifact workspace: a source on Sources
 * (its producer and ID in the address) or a new document written there,
 * or a skill on Skills (one of the
 * library, a new one, or one drafted for an opportunity). It is then the
 * whole page, its own bar the card's top row.
 */
export const useArtifactOpen = (): boolean =>
  useMatches({
    select: (matches) => {
      const leaf = matches.at(-1);
      const search: Record<string, unknown> = leaf?.search ?? {};
      if (leaf?.fullPath === "/brain/sources") {
        return (
          (search.producer !== undefined && search.id !== undefined) ||
          search.compose !== undefined
        );
      }
      return (
        leaf?.fullPath === "/brain/skills" &&
        (search.skill !== undefined ||
          search.compose !== undefined ||
          search.opportunity !== undefined)
      );
    },
  });
