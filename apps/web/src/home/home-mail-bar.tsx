import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { RefObject } from "react";

// Over Home's one mail card: which mail it is of how many, and the way to
// the one before and after it. It stays while the card under it changes,
// so focus stays on the button pressed.

const styles = stylex.create({
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    paddingInlineStart: space["5"],
    paddingInlineEnd: space["3"],
    paddingBlockEnd: space["2"],
  },
  steps: { display: "flex", gap: space["1"] },
});

/** "Mail · 1 of 5", and Previous and Next. */
export const MailBar = ({
  place,
  total,
  onStep,
  label,
}: {
  place: number;
  total: number;
  onStep: (by: 1 | -1) => void;
  /** Where focus goes once a mail was dealt with from the keyboard. */
  label: RefObject<HTMLSpanElement | null>;
}) => {
  const { t } = useLingui();
  return (
    <li data-slot="home-mail-bar" {...stylex.props(styles.bar)}>
      <span ref={label} tabIndex={-1} {...stylex.props(focusRingText)}>
        <Text as="span" color="muted" size="sm">
          {total > 1 ? t`Mail · ${place} of ${total}` : t`Mail`}
        </Text>
      </span>
      {total > 1 ? (
        <span {...stylex.props(styles.steps)}>
          <Button
            aria-label={t`Previous mail`}
            disabled={place <= 1}
            focusableWhenDisabled
            onClick={() => {
              onStep(-1);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ChevronLeftIcon} />
          </Button>
          <Button
            aria-label={t`Next mail`}
            disabled={place >= total}
            focusableWhenDisabled
            onClick={() => {
              onStep(1);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ChevronRightIcon} />
          </Button>
        </span>
      ) : null}
    </li>
  );
};
