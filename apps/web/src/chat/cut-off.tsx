import { Button } from "@grasp-os/ui/components/button";
import { MessageError } from "@grasp-os/ui/components/message";
import { Icon, PlayIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  // As Damsko lays out a failure with its Try again: the words, then the
  // way on beside them, on the next line where there is no room.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/**
 * An answer cut off short of its end, said as Damsko says a failure, with
 * Continue beside it, which picks the turn up where it stopped
 * (`ChatsApi.continueTurn`): under the answer it cut off, or after the
 * thread when it cut off before one.
 */
export const CutOff = ({ onContinue }: { onContinue: () => void }) => (
  <div {...stylex.props(styles.line)}>
    <MessageError>
      <Trans>The answer was cut off.</Trans>
    </MessageError>
    <Button onClick={onContinue} size="sm" variant="outline">
      <Icon icon={PlayIcon} />
      <Trans context="pick up an answer cut off">Continue</Trans>
    </Button>
  </div>
);
