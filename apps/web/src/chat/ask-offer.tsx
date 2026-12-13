import { Button } from "@grasp-os/ui/components/button";
import { Icon, XIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

// A question asked from the page (`useAskInChat`) while the box held the
// person's own draft: kept out of the box, so nothing of theirs is
// overwritten, and offered on one quiet line right above it, on the
// page's own surface: its short name (a card's title), cut to the line,
// then Add to draft, which puts the whole question after their words, and
// the close mark. A screen reader hears the whole question as it is
// offered, politely, and the line is gone once added or let go.

/** A question offered above the box. */
export interface AskOffer {
  /** The question, as it would stand in the box. */
  text: string;
  /** Its short name, for the line: a card's title, a prompt's words. */
  label: string;
  /** Puts it into the box after the person's own words. */
  onAdd: () => void;
  onDismiss: () => void;
}

const styles = stylex.create({
  // The box's width, one row: the name takes what the action leaves.
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
    paddingInlineStart: space["4"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  label: {
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
  },
  action: { flexShrink: 0 },
});

/**
 * The line above the box, while a question is offered; and, always there,
 * what a screen reader is told of it as it comes or changes.
 */
export const AskOfferLine = ({
  offer,
  onAdded,
}: {
  offer: AskOffer | undefined;
  /** After the question went into the box: the box takes the focus. */
  onAdded: () => void;
}) => {
  const { t } = useLingui();
  const question = offer?.text;
  const name = offer?.label;
  return (
    <>
      <output {...stylex.props(visuallyHidden)}>
        {offer === undefined
          ? null
          : t`Kept out of your draft, to add to it: ${question}`}
      </output>
      {offer === undefined ? null : (
        <div data-slot="ask-offer" {...stylex.props(styles.line)}>
          <span title={offer.text} {...stylex.props(styles.label)}>
            {offer.label}
          </span>
          <Button
            aria-label={t`Add to your draft: ${name}`}
            onClick={() => {
              offer.onAdd();
              onAdded();
            }}
            size="xs"
            style={styles.action}
            type="button"
            variant="ghost"
          >
            {t`Add to draft`}
          </Button>
          <Button
            aria-label={t`Don't add it`}
            onClick={() => {
              offer.onDismiss();
            }}
            size="icon-xs"
            style={styles.action}
            type="button"
            variant="ghost"
          >
            <Icon icon={XIcon} />
          </Button>
        </div>
      )}
    </>
  );
};
