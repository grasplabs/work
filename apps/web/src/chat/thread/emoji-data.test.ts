import { isOneEmoji } from "@grasp-os/shared/visible-text";
import { describe, expect, it } from "vite-plus/test";

import { emojiIn } from "./emoji-data.ts";

describe(emojiIn, () => {
  it.each([
    ["de", "Rakete"],
    ["en", "rocket"],
    ["es", "cohete"],
    ["fr", "fusée"],
    ["nl", "raket"],
  ])(
    "names every emoji in %s, each one core takes as a reaction, in a group with a name",
    async (locale, rocket) => {
      const { categories, emojis } = await emojiIn(locale);

      expect(emojis.find(({ emoji }) => emoji === "🚀")?.label).toBe(rocket);
      const groups = new Set(categories.map(({ index }) => index));
      expect(
        emojis.filter(
          ({ emoji, category }) => groups.has(category) && !isOneEmoji(emoji)
        )
      ).toStrictEqual([]);
      expect(categories).toHaveLength(9);
    }
  );
});
