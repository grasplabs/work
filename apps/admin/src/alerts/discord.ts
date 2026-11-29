/**
 * An alert as Grasp's Discord shows it (src/alerts/senders.ts): a card
 * a message, read at a glance, laid out from the words every channel
 * shares (src/alerts/message.ts). Its colour says what happened (red, a
 * failure; green, a recovery; grey, a test), its title what and to what,
 * its description when and why, what happens next and whether someone
 * must act, and its title and one link lead to the admin's page for it.
 * No footer and no timestamp: the stage is a field, and Discord shows
 * when the message came. A test sends its samples as a card each
 * (src/alerts/channels.ts).
 *
 * The limits are Discord's (Message resource, Embed Limits): an embed's
 * title 256 characters, description 4096, 25 fields of a 256-character
 * name and a 1024-character value, and up to 10 embeds a message with at
 * most 6000 of those characters between them. A line is at most 1000
 * characters, and a card of many alerts is split into as many embeds as
 * keep within them, and those into as many posts: every alert's line
 * goes, none is cut off.
 *
 * Threat model, beside the sender's:
 *
 * - Text from outside formatting, pinging or linking. An organization's
 *   name is staff's, and a code or an import's error message can be an
 *   upstream service's words: each is shown as typed, every character
 *   Discord's markdown gives a meaning escaped (`plain`), or inside
 *   inline code, where nothing formats (`code`), and on one line. Nobody
 *   can be pinged anyway (`allowed_mentions`), and embeds never ping.
 * - A long text breaking the post. Each is cut to its limit with an
 *   ellipsis, never inside an escape.
 * - Nothing else reaches the card: what the alert's words hold, and the
 *   admin's own link.
 */
import "@tanstack/react-start/server-only";
import { oneLine, spaced, testLine as testWords, titleOf } from "./message.ts";
import type {
  AlertCard,
  AlertItem,
  AlertMessage,
  AlertWords,
} from "./message.ts";

/** Discord's embed limits (Message resource, Embed Limits). */
const limits = {
  title: 256,
  description: 4096,
  fieldValue: 1024,
  embeds: 10,
  total: 6000,
} as const;

/** Red, green, blurple and grey, as Discord's own palette has them. */
const colors = {
  failure: 0xed_42_45,
  recovery: 0x57_f2_87,
  request: 0x58_65_f2,
  test: 0x99_aa_b5,
};

/** One field of a card. */
interface DiscordField {
  name: string;
  value: string;
  inline: boolean;
}

/** A card, as Execute Webhook takes one in `embeds`. */
export interface DiscordEmbed {
  title: string;
  description: string;
  url?: string;
  color: number;
  fields: DiscordField[];
}

/** What Execute Webhook is sent: up to Discord's ten cards. */
interface DiscordPost {
  embeds: DiscordEmbed[];
}

/**
 * The characters Discord's markdown gives a meaning: emphasis, code,
 * spoilers, quotes, headings and lists, links, mentions, timestamps and
 * emoji, and the colon of `https:` that starts a link.
 */
const markdownCharacters = /[\\*_~`|<>#+\-[\]()@:]/gu;
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/** `text`'s characters as a reader sees them: an emoji or accented letter is one. */
const charactersOf = (text: string): string[] =>
  Array.from(graphemes.segment(text), ({ segment }) => segment);

/** `text`'s characters, each with a meaning in Discord's markdown escaped. */
const escapedCharacters = (text: string): string[] =>
  charactersOf(text).map((character) =>
    character.replaceAll(markdownCharacters, (meaning) => `\\${meaning}`)
  );

/**
 * `tokens` joined, at most `max` characters: cut short with an ellipsis
 * between two tokens when they're longer.
 */
const fit = (tokens: readonly string[], max: number): string => {
  const whole = tokens.join("");
  if (whole.length <= max) {
    return whole;
  }
  let cut = "";
  for (const token of tokens) {
    if (cut.length + token.length > max - 1) {
      break;
    }
    cut += token;
  }
  return `${cut}…`;
};

/**
 * `raw` shown as typed in Discord's markdown, on one line, at most `max`
 * characters: each character with a meaning escaped, and cut short
 * between characters, never inside an escape.
 */
const plain = (raw: string, max: number): string =>
  fit(escapedCharacters(oneLine(raw)), max);

/**
 * `raw` as inline code, which Discord shows as typed: nothing in it
 * formats, mentions or links. A backtick, which would end it, is shown as
 * a modifier grave; at most `max` characters, backticks included.
 */
const code = (raw: string, max: number): string => {
  const characters = charactersOf(oneLine(raw).replaceAll("`", "ˋ"));
  return characters.length === 0 ? "none" : `\`${fit(characters, max - 2)}\``;
};

/** What marks a test, above everything else it says. */
const testLine = `**${testWords}**`;

/** The most characters of one line of a card's description. */
const lineMax = 1000;

/**
 * `words` as Discord shows them, on one line of at most `lineMax`
 * characters: their text escaped, and each time as Discord's timestamp,
 * which every reader sees in their own zone and which never changes
 * after it's posted: the time (`t`), or its date and time (`f`). Cut
 * short between characters or before a timestamp, never inside one.
 */
const discordText = (words: AlertWords): string =>
  fit(
    words.flatMap((part) =>
      typeof part === "string"
        ? escapedCharacters(spaced(part))
        : [
            `<t:${Math.floor(part.time.getTime() / 1000)}:${part.withDay ? "f" : "t"}>`,
          ]
    ),
    lineMax
  ).trim();

/** `link` in a markdown link's parentheses: one of its own ends nothing. */
const linkTarget = (link: string): string =>
  link.replaceAll("(", "%28").replaceAll(")", "%29");

/**
 * `card`'s `items` (all of them unless given) as an embed: their lines,
 * then what happens next, then its one link, each a paragraph of the
 * description, every word escaped.
 */
export const embedOf = (
  card: AlertCard,
  items: readonly AlertItem[] = card.items
): DiscordEmbed => {
  const test = card.tone === "test";
  const { what, about } = titleOf(card, items);
  const title = `${test ? "Test: " : ""}${what}: `;
  const paragraphs = [
    ...(test ? [testLine] : []),
    items.map(({ line }) => discordText(line)).join("\n"),
    card.next.map(discordText).join(" "),
    ...(card.link === null
      ? []
      : [`[Open in the admin dashboard](${linkTarget(card.link)})`]),
  ];
  return {
    title: `${title}${plain(about, limits.title - title.length)}`,
    description: paragraphs.join("\n\n"),
    ...(card.link === null ? {} : { url: card.link }),
    color: colors[card.tone],
    fields: card.fields.map(({ name, value, code: isCode }) => ({
      name,
      value: isCode
        ? code(value, limits.fieldValue)
        : plain(value, limits.fieldValue),
      inline: true,
    })),
  };
};

/** The characters of `embed` Discord counts toward a message's total. */
const weightOf = (embed: DiscordEmbed): number =>
  embed.title.length +
  embed.description.length +
  embed.fields.reduce(
    (fields, { name, value }) => fields + name.length + value.length,
    0
  );

/** Whether `embed` keeps within Discord's limits on its own. */
const fits = (embed: DiscordEmbed): boolean =>
  embed.description.length <= limits.description &&
  weightOf(embed) <= limits.total;

/**
 * `card` as embeds: its items in order, as many to an embed as keep
 * within Discord's limits. One item alone always does: its line is at
 * most `lineMax`, its fields and title bounded.
 */
const embedsOf = (card: AlertCard): DiscordEmbed[] => {
  const embeds: DiscordEmbed[] = [];
  let taken: AlertItem[] = [];
  for (const item of card.items) {
    if (taken.length > 0 && !fits(embedOf(card, [...taken, item]))) {
      embeds.push(embedOf(card, taken));
      taken = [];
    }
    taken.push(item);
  }
  if (taken.length > 0) {
    embeds.push(embedOf(card, taken));
  }
  return embeds;
};

/** `embed` without its link: its title then links nowhere. */
const unlinked = ({
  title,
  description,
  color,
  fields,
}: DiscordEmbed): DiscordEmbed => ({ title, description, color, fields });

/**
 * What Discord is sent for `message`, in order: its cards' embeds, as
 * many to a post as keep within ten and 6000 characters. Discord shows
 * only the first of a post's embeds that share a `url` (it reads them as
 * one gallery), so of a card split in several, only the first in a post
 * links its title; each still ends with the link in its description.
 */
export const discordPostsOf = (message: AlertMessage): DiscordPost[] => {
  const posts: DiscordPost[] = [];
  let embeds: DiscordEmbed[] = [];
  let weight = 0;
  for (const embed of message.cards.flatMap(embedsOf)) {
    const more = weightOf(embed);
    if (
      embeds.length > 0 &&
      (embeds.length === limits.embeds || weight + more > limits.total)
    ) {
      posts.push({ embeds });
      embeds = [];
      weight = 0;
    }
    const linkedBefore = embeds.some(
      ({ url }) => url !== undefined && url === embed.url
    );
    embeds.push(linkedBefore ? unlinked(embed) : embed);
    weight += more;
  }
  if (embeds.length > 0) {
    posts.push({ embeds });
  }
  return posts;
};
