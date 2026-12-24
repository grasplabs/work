import { Button } from "@grasp-os/ui/components/button";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

// A question asked from the page (`useAskInChat`) while the box held the
// person's own draft: kept out of the box, so nothing of theirs is
// overwritten, and offered on the tray over it (the box's
// PromptInputBanner, composer.tsx), in a sentence that says what a press
// does: “Also ask:” and its short name (a card's title), cut to the line;
// then Add, which puts the whole question after their words, and the close
// mark. A screen reader hears the whole question as it is offered, politely
// (`AskOfferSaid`), and the tray is gone once added or let go, the focus
// back in the box.

/** A question offered above the box. */
export interface AskOffer {
  /** The question's own words, without what it quotes. */
  text: string;
  /** Its short name, for the line: a card's title, a prompt's words. */
  label: string;
  /** Puts it into the box after the person's own words. */
  onAdd: () => void;
  onDismiss: () => void;
}

const styles = stylex.create({
  // One line: the name takes what the actions leave.
  words: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/**
 * What a screen reader is told of the question offered, as it comes or
 * changes: politely, the whole question. Kept on the page while nothing is
 * offered (and while questions wait in the box's place), so the words of
 * one that comes are heard.
 */
export const AskOfferSaid = ({ offer }: { offer: AskOffer | undefined }) => {
  const { t } = useLingui();
  const question = offer?.text;
  return (
    <output {...stylex.props(visuallyHidden)}>
      {offer === undefined
        ? null
        : t`Kept out of your draft, to add to it: ${question}`}
    </output>
  );
};

/** What is offered: “Also ask: Why is this late?”. */
export const AskOfferWords = ({ offer }: { offer: AskOffer }) => {
  const { t } = useLingui();
  const name = offer.label;
  return (
    <span
      data-slot="ask-offer"
      title={offer.text}
      {...stylex.props(styles.words)}
    >
      {t({
        message: `Also ask: ${name}`,
        comment:
          "On a small tray over the chat's box, which holds the person's own draft: a question they pressed on the page, to add to what they typed with Add beside it. {name} is the question or a card's title.",
      })}
    </span>
  );
};

/** Adds the offered question to the draft, or lets it go. */
export const AskOfferActions = ({ offer }: { offer: AskOffer }) => {
  const { t } = useLingui();
  const name = offer.label;
  return (
    <>
      <Button
        // Its name starts with the words it shows, for whoever says them.
        aria-label={t`Add to draft: ${name}`}
        onClick={() => {
          offer.onAdd();
        }}
        size="xs"
        type="button"
        variant="ghost"
      >
        {t({
          message: "Add",
          context: "adds a question to the draft in the chat's box",
        })}
      </Button>
      <Button
        aria-label={t`Don't add it`}
        onClick={() => {
          offer.onDismiss();
        }}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </>
  );
};
