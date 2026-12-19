import type { HomePrepared } from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import { Toggle } from "@grasp-os/ui/components/toggle";
import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useNarrow } from "../use-narrow.ts";
import { arrival } from "./collapsible-section.tsx";
import { EnvelopeRows } from "./home-mail-envelope.tsx";
import { AttachFiles, MailFiles } from "./home-mail-files.tsx";
import { answersOf, pickedOf } from "./home-mail-stack.ts";
import type { MailItem, MailReply } from "./home-mail-stack.ts";
import { chat, layout } from "./home-mail-styles.ts";
import { HomeReplyEditor } from "./home-reply-editor.tsx";
import { RewriteStrip } from "./home-rewrite-strip.tsx";
import { useHomeRewrite } from "./use-home-rewrite.ts";

// The person's side of a mail's card, all of it changed where it is read:
// the answers to pick from, the bubble that is their reply, with the words,
// their files and one strip of what can be done to them, and under it who
// gets it, beside Send. What the person writes stays with the answer it
// was written for.

const styles = stylex.create({
  angles: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  files: { paddingBlockEnd: space["3"], paddingInline: space["4"] },
});

/** The answers to pick from, as pills, each with its own reply. */
const Angles = ({
  prepared,
  choice,
  disabled,
  onPick,
}: {
  prepared: HomePrepared;
  choice: number;
  disabled: boolean;
  onPick: (choice: number) => void;
}) => {
  const { t } = useLingui();
  const answers = answersOf(prepared);
  if (answers.length < 2) {
    return null;
  }
  return (
    <fieldset aria-label={t`Your answer`} {...stylex.props(styles.angles)}>
      {answers.map(({ label, declines }, index) => (
        <Toggle
          disabled={disabled}
          key={label ?? String(declines)}
          onPressedChange={() => {
            onPick(index);
          }}
          pressed={index === choice}
          size="sm"
          variant="outline"
        >
          {label ?? (declines ? t`Decline` : t`Reply`)}
        </Toggle>
      ))}
    </fieldset>
  );
};

/** Whether the mail goes out signed, as its mailbox signs; a press changes that. */
const Signature = ({
  signed,
  disabled,
  onSign,
}: {
  signed: boolean;
  disabled: boolean;
  onSign: (signed: boolean) => void;
}) => {
  const { t } = useLingui();
  // A phone has room for the word beside Rewrite, not for the sentence.
  const included = useNarrow() ? t`Signature` : t`Signature included`;
  return (
    <Button
      disabled={disabled}
      onClick={() => {
        onSign(!signed);
      }}
      size="xs"
      tooltip={signed ? t`Send without it` : t`Add your signature`}
      variant="ghost"
    >
      {signed ? <Icon icon={CheckIcon} /> : null}
      {signed ? included : t`No signature`}
    </Button>
  );
};

const Writing = ({
  itemId,
  reply,
  prepared,
  disabled,
  sends,
  onSend,
  onTouch,
}: {
  itemId: string;
  reply: MailReply;
  prepared: HomePrepared;
  disabled: boolean;
  sends: boolean;
  onSend: () => void;
  onTouch: () => void;
}) => {
  const { work, includeSignature, onWork } = reply;
  const rewriting = useHomeRewrite(
    itemId,
    prepared,
    reply,
    !disabled && work.uncertain !== prepared.revision
  );
  return (
    <div
      data-rewriting=""
      {...stylex.props(chat.bubble, chat.mine, chat.written)}
    >
      <div {...stylex.props(arrival.fade)}>
        <HomeReplyEditor
          disabled={disabled}
          rewriting={rewriting}
          onSend={onSend}
          onTouch={onTouch}
        />
      </div>
      {reply.files.length === 0 ? null : (
        <div {...stylex.props(styles.files)}>
          <MailFiles disabled={disabled} reply={reply} />
        </div>
      )}
      <RewriteStrip rewriting={rewriting}>
        {sends ? (
          <>
            {/* Where a phone has no room for all three, the signature takes the next line. */}
            <span {...stylex.props(layout.atEnd)}>
              <AttachFiles disabled={disabled} reply={reply} />
            </span>
            {includeSignature === undefined ? null : (
              <Signature
                disabled={disabled}
                onSign={(next) => {
                  onTouch();
                  onWork({ includeSignature: next });
                }}
                signed={includeSignature}
              />
            )}
          </>
        ) : null}
      </RewriteStrip>
    </div>
  );
};

/** A reply as it goes out. */
export const Compose = ({
  item,
  reply,
  prepared,
  disabled,
  onSend,
}: {
  item: MailItem;
  reply: MailReply;
  prepared: HomePrepared;
  disabled: boolean;
  onSend: () => void;
}) => {
  const { people, work, onWork, onLine, onMove, onPeople, onTidy } = reply;
  const { choice } = pickedOf(prepared, work);
  const sends = item.subject.sending === "on" && people !== null;
  const known = new Set(
    [
      ...item.subject.entry.people,
      ...Object.values(prepared.recipients ?? {}).flat(),
    ].map((address) => address.toLowerCase())
  );
  const touch = () => {
    reply.onTouch();
    if (!work.touched) {
      onWork({ touched: true });
    }
  };
  return (
    <div {...stylex.props(chat.side)}>
      <Angles
        choice={choice}
        disabled={disabled}
        onPick={(next) => {
          reply.onTouch();
          onWork({ choice: next });
        }}
        prepared={prepared}
      />
      <Writing
        key={JSON.stringify([item.id, choice])}
        itemId={item.id}
        reply={reply}
        prepared={prepared}
        disabled={disabled}
        sends={sends}
        onSend={onSend}
        onTouch={touch}
      />
      {people === null ? null : (
        <EnvelopeRows
          from={item.subject.mailbox ?? item.source?.account ?? undefined}
          knows={(address) => known.has(address.toLowerCase())}
          onLine={onLine}
          onMove={onMove}
          onPeople={onPeople}
          onTidy={onTidy}
          onTouch={touch}
          open={reply.lines}
          people={people}
          version={JSON.stringify([item.subject.state, prepared.revision])}
        />
      )}
    </div>
  );
};
