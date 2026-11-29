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
 * most 6000 of those characters between them. A card that breaks one, or
 * can't be built, goes as the plain message instead.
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
import { log } from "@grasp-os/shared/log";

import { testLine as testWords } from "./message.ts";
import type { AlertCard, AlertMessage, AlertWords } from "./message.ts";

/** Discord's embed limits (Message resource, Embed Limits). */
const limits = {
  title: 256,
  description: 4096,
  fieldValue: 1024,
  embeds: 10,
  total: 6000,
} as const;

/** The most characters of a plain message (Execute Webhook's `content`). */
const contentMax = 2000;

/** Red, green and grey, as Discord's own palette has them. */
const colors = { failure: 0xed_42_45, recovery: 0x57_f2_87, test: 0x99_aa_b5 };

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

/** What Execute Webhook is sent: cards, or the plain message they stand for. */
type DiscordPost =
  | { embeds: DiscordEmbed[]; content?: never }
  | { content: string; embeds?: never };

/**
 * The characters Discord's markdown gives a meaning: emphasis, code,
 * spoilers, quotes, headings and lists, links, mentions, timestamps and
 * emoji, and the colon of `https:` that starts a link.
 */
const markdownCharacters = /[\\*_~`|<>#+\-[\]()@:]/gu;
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
// Bidirectional overrides too, which would reorder a line's text.
const breaks = /[\s\p{Cc}\u202A-\u202E\u2066-\u2069]+/gu;

/** `raw` on one line: each run of whitespace, control and direction characters a space. */
const oneLine = (raw: string): string => raw.replaceAll(breaks, " ").trim();

/** `text`'s characters as a reader sees them: an emoji or accented letter is one. */
const charactersOf = (text: string): string[] =>
  Array.from(graphemes.segment(text), ({ segment }) => segment);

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
 * between characters, never inside an escape. The spaces at its ends are
 * kept: it may be a part of a line (`discordText`).
 */
const escaped = (raw: string, max: number): string =>
  fit(
    charactersOf(raw.replaceAll(breaks, " ")).map((character) =>
      character.replaceAll(markdownCharacters, (meaning) => `\\${meaning}`)
    ),
    max
  );

/** `raw` as `escaped` shows it, trimmed: a line, a title or a field of its own. */
const plain = (raw: string, max: number): string => escaped(oneLine(raw), max);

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
 * `words` as Discord shows them, at most about `max` characters: their
 * text escaped (`plain`), and each time as Discord's timestamp, which
 * every reader sees in their own zone and which never changes after it's
 * posted: the time (`t`), or its date and time on another day (`f`).
 */
const discordText = (words: AlertWords, max: number): string =>
  words
    .map((part) =>
      typeof part === "string"
        ? escaped(part, max)
        : `<t:${Math.floor(part.time.getTime() / 1000)}:${part.withDay ? "f" : "t"}>`
    )
    .join("")
    .trim();

/** `link` in a markdown link's parentheses: one of its own ends nothing. */
const linkTarget = (link: string): string =>
  link.replaceAll("(", "%28").replaceAll(")", "%29");

/**
 * `card` as an embed: its lines, then what happens next, then its one
 * link, each a paragraph of the description, every word escaped.
 */
export const embedOf = (card: AlertCard): DiscordEmbed => {
  const test = card.tone === "test";
  const title = `${test ? "Test: " : ""}${card.what}: `;
  const paragraphs = [
    ...(test ? [testLine] : []),
    card.lines.map((line) => discordText(line, lineMax)).join("\n"),
    card.next.map((next) => discordText(next, lineMax)).join(" "),
    ...(card.link === null
      ? []
      : [`[Open in the admin dashboard](${linkTarget(card.link)})`]),
  ];
  return {
    title: `${title}${plain(card.about, limits.title - title.length)}`,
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

/** The characters of `embeds` Discord counts toward a message's total. */
const counted = (embeds: readonly DiscordEmbed[]): number =>
  embeds.reduce(
    (sum, embed) =>
      sum +
      embed.title.length +
      embed.description.length +
      embed.fields.reduce(
        (fields, { name, value }) => fields + name.length + value.length,
        0
      ),
    0
  );

/** A message as a plain post, as Discord took alerts before cards: its subject in bold, its text and its link. */
const plainPost = ({
  subject,
  text,
  link,
}: {
  subject: string;
  text: string;
  link: string | null;
}): DiscordPost => {
  const content = [
    `**${plain(subject, limits.title)}**`,
    plain(text, contentMax - limits.title - 512),
    ...(link === null ? [] : [link]),
  ].join("\n");
  return { content: content.slice(0, contentMax) };
};

/**
 * What Discord is sent for `message`: its cards, or, when they break a
 * limit or can't be built, the plain message.
 */
export const discordPostOf = (message: AlertMessage): DiscordPost => {
  try {
    const embeds = message.cards.map(embedOf);
    if (
      embeds.length === 0 ||
      embeds.length > limits.embeds ||
      embeds.some(
        ({ description }) => description.length > limits.description
      ) ||
      counted(embeds) > limits.total
    ) {
      throw new RangeError("Beyond Discord's embed limits");
    }
    return { embeds };
  } catch (error) {
    log.warn("alerts.plain_post", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return plainPost(message);
  }
};
