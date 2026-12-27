import type { EmojiData } from "frimousse";

// Every emoji for the grid (emoji-grid.tsx), from emojibase's data in the
// page's language: a file of ours for each, loaded as the grid is first
// asked for.

interface BaseEmoji {
  emoji: string;
  label: string;
  /** None for a part of others, such as one letter of a flag. */
  group?: number;
  tags?: string[];
  version: number;
}

interface BaseMessages {
  groups: { key: string; message: string; order: number }[];
}

const path = (locale: string, file: string): string =>
  `../../../node_modules/emojibase-data/${locale}/${file}.json`;

const emojis = import.meta.glob<BaseEmoji[]>(
  "../../../node_modules/emojibase-data/{de,en,es,fr,nl}/data.json",
  { exhaustive: true, import: "default" }
);
const messages = import.meta.glob<BaseMessages>(
  "../../../node_modules/emojibase-data/{de,en,es,fr,nl}/messages.json",
  { exhaustive: true, import: "default" }
);

/**
 * The newest emoji offered, of 2022: a newer one is an empty box on systems
 * whose font lacks it, and a reaction nobody can see is none.
 */
const newestVersion = 15;

/** Each language's emoji, once read. */
const read = new Map<string, EmojiData>();

/** The emoji with their names and groups in `locale`, one of the page's languages. */
export const emojiIn = async (locale: string): Promise<EmojiData> => {
  const before = read.get(locale);
  if (before !== undefined) {
    return before;
  }
  const [all, names] = await Promise.all([
    emojis[path(locale, "data")]?.(),
    messages[path(locale, "messages")]?.(),
  ]);
  if (all === undefined || names === undefined) {
    throw new Error(`No emoji in ${locale}`);
  }
  const data: EmojiData = {
    locale,
    emojis: all.flatMap(({ emoji, group, label, tags = [], version }) =>
      group === undefined || version > newestVersion
        ? []
        : [{ emoji, category: group, label, tags, version }]
    ),
    // Without the group of parts (skin tones, hair), and so without its emoji.
    categories: names.groups
      .filter(({ key }) => key !== "component")
      .map(({ message, order }) => ({
        index: order,
        label: message.charAt(0).toUpperCase() + message.slice(1),
      })),
    // Each emoji is offered as it is, in no other skin tone.
    skinTones: {
      light: "",
      "medium-light": "",
      medium: "",
      "medium-dark": "",
      dark: "",
    },
  };
  read.set(locale, data);
  return data;
};
