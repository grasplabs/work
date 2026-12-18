import type { Customer, IdeaSeed, Ready } from "./company-mail.ts";
import { company } from "./company.ts";
import { asksForTime, facts, slots, times } from "./knowledge.ts";
import { sentenceLimit } from "./playbooks.ts";
import type { Cite, Mail, Playbook, Reply } from "./teammates.ts";
import { closing, write } from "./writing.ts";
import type { Template } from "./writing.ts";

// How a teammate of the preview writes: from the Brain's facts, the
// calendar's free times and its own playbook, so a line taught to it is in
// the next reply it writes, and what the Brain doesn't know is never
// guessed. Pure.

/** Text as its words alone, so a keyword is met at the start of a word. */
const wordsOf = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

export const speaksOf = (
  text: string,
  keywords: readonly string[]
): boolean => {
  const words = wordsOf(text);
  return keywords.some((keyword) => words.includes(` ${keyword.trimStart()}`));
};

/** What the Brain knows of what a text asks, and whether it asks to talk. */
export const findFor = (text: string) => ({
  known: facts.filter(({ askedBy }) => speaksOf(text, askedBy)),
  talks: speaksOf(text, asksForTime),
});

export const firstNameOf = (name: string): string => name.split(" ")[0] ?? name;

/** Who writes, and by what. */
export interface Writer {
  name: string;
  /** Its owner's first name. */
  owner: string;
  playbook: Playbook;
  /** The most sentences, whatever its playbook allows. */
  brief?: number | undefined;
}

/** What stays when a playbook allows only so many sentences: the answer first, then the talk. */
const worth = (key: string): number =>
  ({ offer: 1, open: 2, [closing]: 3 })[key] ?? 0;

const shortened = (
  paragraphs: readonly (readonly Template[])[],
  limit: number | undefined
): (readonly Template[])[] => {
  if (limit === undefined) {
    return [...paragraphs];
  }
  const kept = new Set(
    paragraphs
      .flat()
      .toSorted((a, b) => worth(a.key) - worth(b.key))
      .slice(0, limit)
  );
  return paragraphs.map((paragraph) =>
    paragraph.filter((sentence) => kept.has(sentence))
  );
};

const letter = (
  to: string,
  body: readonly (readonly Template[])[],
  { name, owner, playbook, brief }: Writer,
  cites: readonly Cite[]
): Reply =>
  write(
    [
      [
        {
          key: "greeting",
          about: "the greeting",
          words: to === "" ? "Hi there," : "Hi {first name},",
        },
      ],
      ...shortened(body, brief ?? sentenceLimit(playbook)),
      [
        {
          key: "signature",
          about: "the signature",
          words: `${name}, for ${owner} at ${company}`,
        },
      ],
    ],
    playbook,
    { fills: { "first name": firstNameOf(to), times }, cites }
  );

const opening = (words: string): Template => ({
  key: "open",
  about: "the opening",
  words,
});

const ending = (words: string): Template => ({
  key: closing,
  about: "the last line",
  words,
});

const offer: Template = {
  key: "offer",
  about: "the times to talk",
  words: "Would {times} suit you for a short call?",
};

/** How a reply opens and closes where nothing says otherwise. */
const plainVoice = {
  opens: "Thanks for your message.",
  closes: "Let me know what you think.",
};

/** An answer to `mail`. Where the Brain has none it says so, and asks its owner. */
export const answer = (
  mail: Mail,
  writer: Writer,
  voice: Pick<IdeaSeed, "closes" | "opens"> = plainVoice
): Reply => {
  const { known, talks } = findFor(`${mail.subject} ${mail.text}`);
  if (known.length === 0) {
    return letter(
      mail.from,
      [
        [
          {
            key: "unknown",
            about: "what it doesn’t know",
            words: `Thanks for asking. I am checking this with ${writer.owner}, and you hear from us today.`,
          },
        ],
      ],
      writer,
      []
    );
  }
  return letter(
    mail.from,
    [
      [
        opening(voice.opens),
        ...known.map(({ id, about, reply }) => ({
          key: id,
          about,
          words: reply,
        })),
      ],
      talks ? [offer] : [],
      [ending(voice.closes)],
    ],
    writer,
    [
      ...known.map(({ id, says, where, from, words }): Cite => ({
        id,
        kind: "brain",
        says,
        where,
        from,
        words,
      })),
      ...(talks ? slots : []),
    ]
  );
};

/** A first email, to someone who didn't write. */
export const firstEmail = (
  to: Pick<NonNullable<Ready["opens"]>, "name" | "says">,
  writer: Writer
): Reply =>
  letter(
    to.name,
    [
      [
        opening("We haven’t met yet, so I will keep this short."),
        { key: "reason", about: "why you write", words: to.says },
      ],
      [ending("Is that worth a short call?")],
    ],
    writer,
    []
  );

/** A follow-up to a customer, with two times to talk. */
export const followUp = (customer: Customer, writer: Writer): Reply =>
  letter(
    customer.name,
    [
      [{ key: "reason", about: "why you write", words: customer.says }],
      [offer],
      [ending("Let me know what you think.")],
    ],
    writer,
    [customer.cite, ...slots]
  );
