import { useMatch } from "@tanstack/react-router";

import { keptWord } from "../../stored-preference.ts";

// The colour of the chat box's working light and success halo, the
// person's own. Chosen in Settings › Appearance
// (settings/chat-look-settings.tsx), drawn by every chat box
// (composer.tsx). A UI preference kept in this browser's storage, one entry
// per person (stored-preference.ts).

/** The lights a person may choose: Grasp's own and two soft colours. */
export const composerLights = ["default", "mint", "lavender"] as const;

export type ComposerLight = (typeof composerLights)[number];

const firstLight: ComposerLight = "default";

const kept = keptWord("grasp-composer", firstLight);

/** The light a kept word names; the first where it names none. */
const lightOf = (word: string): ComposerLight =>
  composerLights.find((each) => each === word) ?? firstLight;

/** Keeps `light` as `userId`'s choice in this browser, and shows it wherever it is drawn. */
export const chooseComposerLight = (
  userId: string,
  light: ComposerLight
): void => {
  kept.keep(userId, light);
};

/** The light `userId` chose in this browser, following a change made anywhere; the first for nobody. */
export const useComposerLight = (userId: string | undefined): ComposerLight =>
  lightOf(kept.useWord(userId));

/** The light of the person signed in here; the first outside the signed-in pages. */
export const useOwnComposerLight = (): ComposerLight =>
  useComposerLight(
    useMatch({ from: "/_shell", shouldThrow: false })?.context.identity.userId
  );
