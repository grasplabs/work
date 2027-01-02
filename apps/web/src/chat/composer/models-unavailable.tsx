import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { ModelsUnavailable } from "../global-chat.tsx";
import { ownGround } from "../over-log.tsx";

// Why nothing can be asked yet, with the way out: core out of reach, or
// refusing to say which models there are. The box says it on its own tray
// (composer.tsx); under the agent's questions, which take its place, it is
// a line of its own. No AI provider is the box's own to say (composer.tsx).

const styles = stylex.create({
  notice: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["2"],
    paddingBlock: space["1"],
    paddingInline: space["3"],
  },
});

/** Why the models can't be read, where they can't: a question held for them goes unsent with these words. */
export const unavailableText = (
  why: ModelsUnavailable | undefined
): string | undefined => (why?.why === "read" ? why.text : undefined);

/** Reads the models once more. */
export const RetryModels = ({ onRetry }: { onRetry: () => void }) => (
  <Button onClick={onRetry} size="xs" variant="ghost">
    <Trans>Try again</Trans>
  </Button>
);

/** Why nothing can be answered yet, under the questions in the box's place. */
export const ModelsUnavailableNotice = ({
  text,
  onRetry,
}: {
  text: string | undefined;
  onRetry?: (() => void) | undefined;
}) =>
  text === undefined ? null : (
    <div {...stylex.props(styles.notice, ownGround)}>
      <Text color="muted" size="xs">
        {text}
      </Text>
      {onRetry === undefined ? null : <RetryModels onRetry={onRetry} />}
    </div>
  );
