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

/**
 * What to check in `text`, the reply as it stands: words the person took out
 * are not asked about. That it says something was done stays, as at the
 * Soul's desk: other words can say the same.
 */
const notesIn = ({ notes }: HomeWriter, text: string): HomeWriter["notes"] =>
  notes.filter(({ shown, why }) => why === "done" || stands(text, shown));

/** Whether a reply a Soul wrote, as it stands now, has something open or to check: what its folded lines say. */
export const isToCheck = (
  { ask, writer }: HomePrepared,
  text: string
): boolean =>
  writer !== undefined &&
  (ask !== null ||
    writer.reasons.length > 0 ||
    notesIn(writer, text).length > 0);

/** What there is to check, a line for each. */
export const WriterNotes = ({
  writer,
  text,
}: {
  writer: HomeWriter;
  text: string;
}) => {
  const { name, reasons } = writer;
  const facts = useFactNotes(notesIn(writer, text), name);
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
