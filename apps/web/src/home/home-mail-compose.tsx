import type { HomePrepared } from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Toggle } from "@grasp-os/ui/components/toggle";
import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { arrival } from "./collapsible-section.tsx";
import { EnvelopeRows } from "./home-mail-envelope.tsx";
import { AttachFiles, MailFiles } from "./home-mail-files.tsx";
import { answersOf, pickedOf } from "./home-mail-stack.ts";
import type { MailItem, MailReply } from "./home-mail-stack.ts";
import { layout, surface } from "./home-mail-styles.ts";
import { HomeReplyEditor } from "./home-reply-editor.tsx";

// What goes out in the person's name, all of it changed where it is read:
// the envelope, the answers to pick from, the words and their files, and
// under them one strip of what belongs to this mail alone: its files and
// whether it is signed. What the person writes stays with the answer it
// was written for.

const styles = stylex.create({
  // The answers' own room, over the words.
  over: { paddingBlockStart: space["4"], paddingInline: space["4"] },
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
  strip: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    rowGap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: { default: "3rem", [media.maxSmOrCoarse]: "3.25rem" },
    paddingBlock: space["2"],
    // With an `xs` button's own room, its words stand on the letter's edge.
    paddingInline: space["1"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    borderEndStartRadius: `calc(${radius.lg} - ${size.hairline})`,
    borderEndEndRadius: `calc(${radius.lg} - ${size.hairline})`,
    cornerShape: radius.shape,
    outline: "none",
  },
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
    <div {...stylex.props(styles.over)}>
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
    </div>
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
      {signed ? t`Signature included` : t`No signature`}
    </Button>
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
  const { people, work, includeSignature, onWork, onLine, onPeople, onTidy } =
    reply;
  const { choice, text } = pickedOf(prepared, work);
  const sends = item.subject.sending === "on" && people !== null;
  const known = new Set(
    [
      ...item.subject.entry.people,
      ...Object.values(prepared.recipients ?? {}).flat(),
    ].map((address) => address.toLowerCase())
  );
  const touch = () => {
    if (!work.touched) {
      onWork({ touched: true });
    }
  };
  return (
    <div {...stylex.props(surface.block, surface.outgoing)}>
      {people === null ? null : (
        <EnvelopeRows
          from={item.subject.mailbox ?? item.source?.account ?? undefined}
          knows={(address) => known.has(address.toLowerCase())}
          onLine={onLine}
          onPeople={onPeople}
          onTidy={onTidy}
          onTouch={touch}
          open={reply.lines}
          people={people}
        />
      )}
      <Angles
        choice={choice}
        disabled={disabled}
        onPick={(next) => {
          onWork({ choice: next });
        }}
        prepared={prepared}
      />
      <div {...stylex.props(layout.stack)}>
        <div key={choice} {...stylex.props(arrival.fade)}>
          <HomeReplyEditor
            disabled={disabled}
            onChange={(words) => {
              onWork({
                choice,
                texts: { ...work.texts, [choice]: words },
                revision: prepared.revision,
              });
            }}
            onSend={onSend}
            onTouch={touch}
            text={text}
          />
        </div>
        {reply.files.length === 0 ? null : (
          <div {...stylex.props(styles.files)}>
            <MailFiles disabled={disabled} reply={reply} />
          </div>
        )}
        {sends ? (
          <div {...stylex.props(styles.strip, surface.ground)}>
            <span {...stylex.props(layout.atEnd)}>
              <AttachFiles disabled={disabled} reply={reply} />
              {includeSignature === undefined ? null : (
                <Signature
                  disabled={disabled}
                  onSign={(next) => {
                    onWork({ includeSignature: next });
                  }}
                  signed={includeSignature}
                />
              )}
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
};
