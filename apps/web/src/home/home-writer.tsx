import { stripIgnorables } from "@grasp-os/shared/chat";
import type {
  HomePrepared,
  HomeWriter,
} from "@grasp-os/shared/home-preferences";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { SoulHead } from "../souls/soul-head.tsx";
import { useDoubts, useFactNotes } from "../teammates/fact-notes.ts";
import { pickedOf } from "./home-mail-stack.ts";
import type { MailWork } from "./home-mail-stack.ts";
import { layout } from "./home-mail-styles.ts";

// A reply on Home that one of the person's own Souls wrote: who, over it,
// and what to look at before it goes out, under it, in the words of the
// Soul's own desk.

const styles = stylex.create({
  row: { gap: space["2"], paddingBlock: space["2"] },
  notes: { gap: space["1"], paddingBlockStart: space["2"] },
});

/** Who wrote the reply under it; a press opens its page, where it is taught. */
export const WrittenBy = ({
  writer: { teammateId, name, hue, shape },
}: {
  writer: HomeWriter;
}) => (
  <div {...stylex.props(layout.row, layout.edge, styles.row)}>
    <SoulHead look={{ hue, shape }} size="sm" />
    <Text size="sm">
      <TextLink asChild variant="plain">
        <Link search={{ item: teammateId }} to="/teammates">
          <Trans>Written by {name}</Trans>
        </Link>
      </TextLink>
    </Text>
  </div>
);

/** `text` as core reads it to find what to check (draft-facts.ts `seen`): "1.200 €" has another space in it as a rule. */
const seen = (text: string) => stripIgnorables(text, "plain").normalize("NFKC");

/** The figures of `text`, and those it has with nothing in between: "1.200,00" may be written "1200", an account number in one piece. */
const figuresOf = (text: string): string[][] =>
  [text, text.replaceAll(/[.,]00(?!\d)|(?<=\d)[.,'’ /-](?=\d)/gu, "")].map(
    (each) => each.match(/\d+/gu) ?? []
  );

/** Whether `shown` may still stand in `text`: by its figures where it has any, as "9 March" does in "9 maart" once it is rewritten. */
const stands = (text: string, shown: string): boolean => {
  const [said, words] = [seen(text), seen(shown)];
  const inText = new Set(figuresOf(said).flat());
  return /\d/u.test(words)
    ? figuresOf(words).some((each) => each.every((one) => inText.has(one)))
    : said.toLowerCase().includes(words.toLowerCase());
};

/** The words of `text`, without what divides them. */
const wordsOf = (text: string): string[] =>
  seen(text)
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a sentence of `text` still says `claim`, by more than half of its words: a letter or a word changed takes nothing back. */
const says = (text: string, claim: string): boolean => {
  const words = wordsOf(claim);
  return text.split(/(?<=[.!?])\s|\n/u).some((sentence) => {
    const said = new Set(wordsOf(sentence));
    return words.filter((word) => said.has(word)).length * 2 > words.length;
  });
};

/**
 * What to check in the reply as it stands: words the person took out are not
 * asked about. That something was done stays once a rewrite had it to
 * change, for other words can say the same.
 */
const notesIn = (
  prepared: HomePrepared,
  { notes }: HomeWriter,
  work: MailWork
): HomeWriter["notes"] => {
  const { choice, text } = pickedOf(prepared, work);
  const rewritten = (work.texts[choice]?.steps ?? []).filter(
    ({ kind }) => kind === "rewritten"
  );
  return notes.filter(({ shown, why }) =>
    why === "done"
      ? [text, ...rewritten.map(({ before }) => before)].some((each) =>
          says(each, shown)
        )
      : stands(text, shown)
  );
};

/** Whether a reply a Soul wrote, as it stands now, has something open or to check: what its folded lines say. */
export const isToCheck = (prepared: HomePrepared, work: MailWork): boolean => {
  const { ask, writer } = prepared;
  return (
    writer !== undefined &&
    (ask !== null ||
      writer.reasons.length > 0 ||
      notesIn(prepared, writer, work).length > 0)
  );
};

/** What there is to check, a line for each. */
export const WriterNotes = ({
  prepared,
  writer,
  work,
}: {
  prepared: HomePrepared;
  writer: HomeWriter;
  work: MailWork;
}) => {
  const { name, reasons } = writer;
  const facts = useFactNotes(notesIn(prepared, writer, work), name);
  const doubts = useDoubts();
  const lines = [...facts, ...reasons.map((reason) => doubts[reason])];
  return lines.length === 0 ? null : (
    <div {...stylex.props(layout.stack, layout.edge, styles.notes)}>
      {lines.map((line) => (
        <Text as="p" key={line} size="sm">
          {line}
        </Text>
      ))}
    </div>
  );
};
