import type { Card as DraftCard } from "@grasp-os/shared/teammates";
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
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { changedUnder, Checking, useAsk } from "./checking.tsx";
import type { Checked, Writer } from "./checking.tsx";
import { useCopied } from "./draft-words.ts";
import { Folded } from "./folded.tsx";
import { useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { Sources } from "./sources.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import {
  settledWords,
  undoDraft,
  wordsIn,
  wordsSettled,
} from "./undo-draft.ts";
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
  was: { padding: space["4"], marginBlockEnd: space["2"] },
  rests: { paddingBlockEnd: space["4"] },
  whose: { paddingBlockEnd: space["2"] },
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

/** Words of a draft that is settled, to read; `whose` says who wrote them, where that isn't plain. */
const Said = ({
  label,
  text,
  whose,
}: {
  label: string;
  text: string;
  whose?: string;
}) => (
  <>
    {whose === undefined ? null : (
      <div {...stylex.props(layout.edge, styles.whose)}>
        <Text as="p" color="muted" size="sm">
          {whose}
        </Text>
      </div>
    )}
    <section
      aria-label={label}
      {...stylex.props(
        layout.stack,
        surface.inset,
        surface.block,
        surface.outgoing,
        styles.was
      )}
    >
      <Folded text={text} />
    </section>
  </>
);

/**
 * What it said, to read without opening it again. What someone changed as
 * they copied it isn't kept, so nothing here is given for what was sent:
 * the person's own words are said to be theirs, and the teammate's its own.
 */
const Was = ({
  card,
  name,
  you,
}: {
  card: Checked["card"];
  name: string;
  you: string;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const copiedBy = useCopied();
  const [settled] = useKept<Words>(settledWords(card));
  // Theirs still where someone else finished it under them.
  const [kept] = useKept<Words>(wordsIn(card));
  const own = wordsSettled(card, [settled, kept]);
  const { body, block, copied } = card;
  const text =
    body === null
      ? ""
      : [body, block].filter((each) => each !== "").join("\n\n");
  const isEdited = copied?.edited === true;
  const copier = copied?.by.name ?? "";
  const edited =
    copied?.by.userId === you
      ? t`You copied an edited version. The final wording isn’t saved.`
      : t`${copier} copied an edited version. The final wording isn’t saved.`;
  const who = isEdited ? edited : copiedBy(card, you, now);
  return (
    <>
      {who === undefined ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            {who}
          </Text>
        </div>
      )}
      {own === undefined ? null : (
        <Said
          label={t`Your text`}
          text={own.text}
          whose={t`This is what you wrote in it:`}
        />
      )}
      {text === "" ? null : (
        <Said
          label={t`The reply`}
          text={text}
          whose={
            isEdited || own !== undefined
              ? t`This is what ${name} wrote:`
              : undefined
          }
        />
      )}
      {card.sources.length === 0 ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Sources sources={card.sources} />
        </div>
      )}
    </>
  );
};

/** One that was finished or dismissed: a line that says so, Undo, and what it said. */
const Settled = ({ card, put, onSettled, writer, you }: Checked) => {
  const { t } = useLingui();
  const now = useMinute();
  const { ask, busy, failed } = useAsk();
  const core = useCore();
  const { settled } = card;
  const when = settled === null ? "" : mailTime(settled.at, now);
  const by = settled?.by;
  const name = by?.name;
  return (
    <>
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
      <Was card={card} name={writer.name} you={you} />
    </>
  );
};

/** A draft's body in any state: being written, to check, or gone. `waiting` stands while it is first read. */
export const DraftBody = ({
  read: { card, gone, failed, put },
  teammateId,
  draftId,
  writer,
  you,
  waiting,
  onSettled,
  onAnew,
}: Omit<Checked, "card" | "put"> & {
  read: DraftRead;
  teammateId: DraftCard["teammateId"];
  draftId: string;
  waiting: ReactNode;
}): ReactNode => {
  const { t } = useLingui();
  const [kept] = useKept<Words>(wordsIn({ teammateId, draftId }));
  const [changed] = useKept<true>(changedUnder({ teammateId, draftId }));
  // Written again as this person copied it: said whatever became of it.
  const warning =
    changed === undefined ? null : (
      <div {...stylex.props(layout.edge, styles.rests)}>
        <Text as="p" size="sm">
          <Trans>
            This reply changed while you copied it. Don’t use what you copied.
          </Trans>
        </Text>
      </div>
    );
  if (gone) {
    return (
      <Left text={kept?.text} why={t`This request is no longer available.`} />
    );
  }
  if (card === undefined) {
    return failed === undefined ? (
      waiting
    ) : (
      <Left text={kept?.text} why={failed} />
    );
  }
  if (card.state === "writing") {
    return (
      <>
        {warning}
        <Writing writer={writer} />
      </>
    );
  }
  const checked = { card, onAnew, onSettled, put, writer, you };
  return (
    <>
      {warning}
      {card.state === "review" ? (
        <Checking {...checked} />
      ) : (
        <Settled {...checked} />
      )}
      {failed === undefined ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            <Trans>
              Changes by others can’t be seen right now. Trying again.
            </Trans>
          </Text>
        </div>
      )}
    </>
  );
};
