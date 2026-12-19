import { Button } from "@grasp-os/ui/components/button";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { copyText } from "../copy.ts";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import { layout, prose } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { Checking, useAsk } from "./checking.tsx";
import type { Checked, Writer } from "./checking.tsx";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { undoDraft, wordsIn } from "./undo-draft.ts";
import type { Words } from "./undo-draft.ts";
import type { DraftRead } from "./use-draft.ts";

// One draft in whatever state it is, the same in its teammate's
// conversation and on Home: being written, to check, finished, or gone.

const styles = stylex.create({
  writing: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["4"],
  },
  settled: { gap: space["3"], paddingBlock: space["4"] },
  alone: { gap: space["3"], paddingBlock: space["4"] },
  quote: { whiteSpace: "pre-wrap" },
});

/** In the place where the draft will open, for as long as it is being written. */
export const Writing = ({ writer }: { writer: Writer }) => {
  const { t } = useLingui();
  const { name } = writer;
  const words = t`${name} is writing…`;
  return (
    <div {...stylex.props(layout.edge, styles.writing)}>
      <TeammateAvatar look={writer.look} mood="working" />
      <output {...stylex.props(look.stack, look.small)}>
        <Shimmer>{words}</Shimmer>
        <span {...stylex.props(look.tiny, look.muted)}>
          <Trans>You can leave this page.</Trans>
        </span>
      </output>
    </div>
  );
};

/** The person's words in a draft that isn't theirs to check any more. */
const Left = ({ why, text }: { why: string; text: string | undefined }) => {
  const { t } = useLingui();
  const [copied, setCopied] = useState(false);
  return (
    <div {...stylex.props(look.stack, layout.edge, styles.alone)}>
      <Text as="p" size="sm">
        {why}
      </Text>
      {text === undefined ? null : (
        <>
          <Text as="p" color="muted" size="sm">
            <Trans>This is what you wrote in it:</Trans>
          </Text>
          <p {...stylex.props(prose.text, styles.quote)}>{text}</p>
          <span>
            <Button
              onClick={async () => {
                setCopied(await copyText(text));
              }}
              size="sm"
              variant="outline"
            >
              {copied ? t`Copied` : t`Copy my text`}
            </Button>
          </span>
        </>
      )}
    </div>
  );
};

/** One that was finished or dismissed: a line that says so, and Undo. */
const Settled = ({ card, put, onSettled, you }: Checked) => {
  const { t } = useLingui();
  const now = useMinute();
  const { ask, busy, failed } = useAsk();
  const core = useCore();
  const { settled } = card;
  const when = settled === null ? "" : mailTime(settled.at, now);
  const by = settled?.by;
  const name = by?.name;
  return (
    <div {...stylex.props(look.row, layout.edge, styles.settled)}>
      {card.state === "done" ? (
        <CompletionCheckmark scale="md" />
      ) : (
        <span {...stylex.props(look.quietIcon)}>
          <Icon icon={ArchiveIcon} />
        </span>
      )}
      <span {...stylex.props(look.stack, look.grow)}>
        <output {...stylex.props(look.small, look.medium)}>
          {card.state === "done"
            ? t`Done`
            : t({ message: "Dismissed", context: "a draft nobody will use" })}
        </output>
        {typeof name === "string" ? (
          <span {...stylex.props(look.tiny, look.muted)}>
            {by?.userId === you ? t`You, ${when}` : t`${name}, ${when}`}
          </span>
        ) : null}
        <Failed why={failed} />
      </span>
      {card.actions.includes("undoDraft") ? (
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={async () => {
            const back = await ask(
              async (session) => await undoDraft(core, session, card)
            );
            if (back !== undefined) {
              put(back);
              onSettled(back);
            }
          }}
          size="sm"
          variant="outline"
        >
          <Trans>Undo</Trans>
        </Button>
      ) : null}
    </div>
  );
};

/** A draft's body in any state: being written, to check, or gone. `waiting` stands while it is first read. */
export const DraftBody = ({
  read: { card, gone, failed, put },
  draftId,
  writer,
  you,
  waiting,
  onSettled,
}: Omit<Checked, "card" | "put"> & {
  read: DraftRead;
  draftId: string;
  waiting: ReactNode;
}): ReactNode => {
  const [kept] = useKept<Words>(wordsIn(draftId));
  if (gone !== undefined) {
    return <Left text={kept?.text} why={gone} />;
  }
  if (card === undefined) {
    return failed === undefined ? (
      waiting
    ) : (
      <Left text={kept?.text} why={failed} />
    );
  }
  if (card.state === "writing") {
    return <Writing writer={writer} />;
  }
  const checked = { card, onSettled, put, writer, you };
  return card.state === "review" ? (
    <Checking {...checked} />
  ) : (
    <Settled {...checked} />
  );
};
