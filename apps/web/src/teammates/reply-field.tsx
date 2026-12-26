import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { prose } from "../home/home-mail-styles.ts";
import { ReplyTextarea } from "../home/reply-textarea.tsx";

const styles = stylex.create({
  // What goes with the words and is not written in: prices, times.
  fixed: {
    marginInline: space["4"],
    paddingBlock: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    fontVariantNumeric: "tabular-nums",
  },
  // The mail's own end, not the reviewer's to write in here.
  signature: {
    marginInline: space["4"],
    paddingBlockEnd: space["3"],
    color: colors.mutedForeground,
  },
});

/** The words of a draft, in the field Home's replies have. */
export const ReplyField = ({
  label,
  text,
  readOnly,
  fixed,
  signature,
  onWrite,
  onSend,
}: {
  label: string;
  text: string;
  /** Read, not written in: it can't be used now, or it is on its way. */
  readOnly: boolean;
  /** What stands under the words and is copied with them. */
  fixed?: ReactNode;
  /** What its mailbox puts under it all as it is sent. */
  signature?: string | undefined;
  onWrite: (text: string) => void;
  /** ⌘ or Ctrl and Enter. */
  onSend: () => void;
}) => (
  <>
    <ReplyTextarea
      aria-label={label}
      onChange={({ currentTarget }) => {
        onWrite(currentTarget.value);
      }}
      onSend={onSend}
      readOnly={readOnly}
      value={text}
    />
    {fixed === undefined ? null : (
      <p {...stylex.props(prose.text, styles.fixed)}>{fixed}</p>
    )}
    {signature === undefined ? null : (
      <p {...stylex.props(prose.text, styles.signature)}>{signature}</p>
    )}
  </>
);
