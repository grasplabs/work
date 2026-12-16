import type { HomePrepared } from "@grasp-os/shared/home-preferences";
import { hasDraft, needsAnswer } from "@grasp-os/shared/home-preferences";
import { hasUnresolvedPlaceholders } from "@grasp-os/shared/home-skills";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  EyeOffIcon,
  Icon,
  PencilIcon,
  PencilOffIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { ExactText } from "../chat/held-writes.tsx";
import { codeText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { Why } from "../why-tooltip.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import type { Answer } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import { DraftFields } from "./home-draft-bundle.tsx";
import type { HomeItem } from "./home-items.ts";
import { MailDetails } from "./home-mail-details.tsx";
import { AttachFiles, MailFiles, useFileHold } from "./home-mail-files.tsx";
import { answersOf, isMail, pickedOf } from "./home-mail-stack.ts";
import type { MailItem, MailReply } from "./home-mail-stack.ts";
import { HomeReplyEditor } from "./home-reply-editor.tsx";

// The body of a mail that needs the person: the mail itself, why it
// matters, and the reply prepared for it, to read, change and send
// without leaving Home. A decision offers its answers as pills, each with
// its own reply; what the person writes stays with the answer it was
// written for. Nothing goes out but by their press: Send says whom it
// reaches, and waits, saying why, while a gap in [brackets] is left or
// nothing is written yet; what Grasp could do beside it in another app is
// shown with exactly what it would send, one button each. Core checks all
// of it again (core's home-send.ts).

const styles = stylex.create({
  pills: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  standalone: { paddingInline: space["5"], paddingBlock: space["4"] },
  fields: { paddingBlockEnd: space["3"] },
  signature: { display: "flex", paddingBlockStart: space["2"] },
  signatureToggle: { maxWidth: "100%" },
  signatureText: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
  followUp: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  followUpWords: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexBasis: "14rem",
    minWidth: 0,
    gap: space["1"],
  },
});

/**
 * What a mail card's chat button starts with: the mail, what it asks, and
 * the reply as it stands, for the person to say what to change.
 */
export const useMailQuestion = (
  item: HomeItem,
  reply: MailReply | undefined
): { label: string; text: string; primary: boolean } | undefined => {
  const { t } = useLingui();
  if (!isMail(item) || reply === undefined) {
    return undefined;
  }
  const { entry } = item.subject;
  const about = entry.subject ?? item.title;
  const who = entry.from ?? about;
  const { text } = pickedOf(reply.prepared, reply.work);
  return {
    primary: reply.prepared !== null && needsAnswer(reply.prepared),
    label: t`Adjust in chat`,
    text: [
      text === ""
        ? t`Help me answer ${who} about “${about}”.`
        : t`Help me adjust my reply to ${who} about “${about}”.`,
      entry.summary,
      reply.prepared?.ask ?? null,
      text === "" ? null : t`This is my reply so far:`,
      text === "" ? null : text,
    ]
      .filter((part) => part !== null)
      .join("\n\n"),
  };
};

/** The app a follow-up goes to and its tool, as an approval in the Inbox says them. */
const Where = ({ app: connection, tool }: { app: string; tool: string }) => {
  const { t } = useLingui();
  const where = t`${connection} (${tool})`;
  return <Trans>On {where}</Trans>;
};

/**
 * What Grasp could do in another app beside the reply, each done only once
 * pressed, under the app and the tool it uses and all of what it writes
 * there: never behind a press. The button's words are a model's, so they
 * never stand alone.
 */
const FollowUps = ({
  act,
  item,
  prepared: { followUps, revision },
}: {
  act: CardAct;
  item: MailItem;
  prepared: HomePrepared;
}) => {
  const { t } = useLingui();
  const id = useId();
  return followUps.map(({ label, summary, input, app, tool, done }, index) => (
    <div key={`${revision}:${index}`} {...stylex.props(styles.followUp)}>
      <div {...stylex.props(styles.followUpWords)}>
        <Text id={`${id}-${index}`} size="sm" weight="medium">
          <Where app={app} tool={tool} />
        </Text>
        <Text size="sm">{summary}</Text>
        <Text color="muted" size="xs">{t`Exactly what Grasp sends`}</Text>
        <ExactText input={input} name={t`Exactly what Grasp sends`} />
      </div>
      <Button
        aria-describedby={`${id}-${index}`}
        disabled={act.busy || done}
        onClick={() => {
          void act.settle(
            async (session) => {
              await session.home.followUp({
                itemId: item.id,
                revision,
                index,
              });
            },
            t`Done: ${label}`,
            "answered",
            true
          );
        }}
        size="sm"
        variant="outline"
      >
        {done ? t`Done` : label}
      </Button>
    </div>
  ));
};

/** Why Send waits; undefined once it can go. */
const useHeld = ({
  item,
  prepared,
  text,
  refused,
}: {
  item: MailItem;
  prepared: HomePrepared | null;
  text: string;
  refused: string | undefined;
}): string | undefined => {
  const { t } = useLingui();
  const { sending } = item.subject;
  if (prepared === null || !hasDraft(prepared)) {
    return undefined;
  }
  if (sending === "off") {
    return codeText("home.sending_off", "");
  }
  if (sending === "none" || prepared.recipients === null) {
    return t`This mail can't be answered from Home. Answer it in your mailbox.`;
  }
  // It may have gone out: core never sends it again, so pressing once more does nothing.
  if (refused === "home.send_unknown") {
    return undefined;
  }
  if (text.trim() === "") {
    return t`Write your reply first, then send it.`;
  }
  return hasUnresolvedPlaceholders(text)
    ? codeText("home.placeholder_left", "")
    : undefined;
};

const showPreview = (reply: MailReply, text: string) =>
  text !== "" || reply.work.editing || reply.files.length > 0;

/** Why the mail matters, its answers to pick from, and the one picked, to read or change. */
const AnswerPart = ({
  act,
  prepared,
  reply,
  item,
  bundled,
}: {
  act: CardAct;
  prepared: HomePrepared;
  item: MailItem;
  bundled: boolean;
  reply: MailReply;
}) => {
  const { t } = useLingui();
  const { work, onWork, includeSignature } = reply;
  const signatureLabel =
    includeSignature === true ? t`Signature added` : t`Signature removed`;
  const choices = answersOf(prepared);
  const { choice, text } = pickedOf(prepared, work);
  const preview = (
    <div
      {...stylex.props(
        !bundled && cardStyles.frame,
        !bundled && styles.standalone
      )}
    >
      {prepared.recipients === null ? null : (
        <div {...stylex.props(styles.fields)}>
          <DraftFields item={item} reply={reply} />
        </div>
      )}
      <div {...stylex.props(prepared.recipients !== null && cardStyles.under)}>
        <HomeReplyEditor
          text={text}
          editing={work.editing}
          disabled={act.busy}
          onEdit={() => {
            onWork({ choice, editing: true });
          }}
          onChange={(words) => {
            onWork({
              choice,
              texts: { ...work.texts, [choice]: words },
              revision: prepared.revision,
            });
          }}
        />
      </div>
      <MailFiles reply={reply} disabled={act.busy} />
      {includeSignature === undefined ||
      item.subject.sending !== "on" ||
      prepared.recipients === null ? null : (
        <div {...stylex.props(cardStyles.under, styles.signature)}>
          <Toggle
            size="xs"
            style={styles.signatureToggle}
            aria-label={signatureLabel}
            tooltip={signatureLabel}
            pressed={includeSignature}
            disabled={act.busy}
            onPressedChange={(next) => {
              onWork({ includeSignature: next });
            }}
          >
            <Icon icon={includeSignature ? PencilIcon : PencilOffIcon} />
            <span {...stylex.props(styles.signatureText)}>
              {signatureLabel}
            </span>
          </Toggle>
        </div>
      )}
    </div>
  );
  // Words written on another draft stay, said to be so: a newer message came since.
  return (
    <>
      {prepared.whyContext === null ? null : (
        <Text color="muted" size="sm">
          {prepared.whyContext}
        </Text>
      )}
      {prepared.recommendation === null ? null : (
        <Text size="sm">{prepared.recommendation}</Text>
      )}
      {prepared.ask === null ? null : <Text size="sm">{prepared.ask}</Text>}
      {choices.length < 2 ? null : (
        <fieldset aria-label={t`Your answer`} {...stylex.props(styles.pills)}>
          {choices.map(({ label, declines: no }, index) => (
            <Toggle
              disabled={act.busy}
              key={label ?? String(no)}
              onPressedChange={() => {
                onWork({ choice: index });
              }}
              pressed={index === choice}
              size="sm"
              variant="outline"
            >
              {label ?? (no ? t`Decline` : t`Reply`)}
            </Toggle>
          ))}
        </fieldset>
      )}
      {choices.length > 0 && showPreview(reply, text) ? preview : null}
      {choices.length > 0 &&
      Object.keys(work.texts).length > 0 &&
      work.revision !== prepared.revision ? (
        <Text
          color="muted"
          size="sm"
        >{t`This conversation changed since you wrote your reply. Check it before you send it.`}</Text>
      ) : null}
    </>
  );
};

const MailTools = ({
  act,
  prepared,
  muteFull,
  onMute,
  copy,
}: {
  act: CardAct;
  prepared: HomePrepared | null;
  muteFull: boolean;
  onMute: () => void;
  copy: string;
}) => {
  const { t } = useLingui();
  const muteLabel = t`Don't show similar`;
  const muteWhy = muteFull
    ? t`Your Don't show me list is full. Remove one in Home preferences.`
    : muteLabel;

  const mute = (
    <Why why={muteWhy}>
      <Button
        aria-label={muteLabel}
        disabled={act.busy || muteFull}
        focusableWhenDisabled
        onClick={onMute}
        size="icon"
        tooltip={false}
        variant="outline"
      >
        <Icon icon={EyeOffIcon} />
      </Button>
    </Why>
  );
  const tools =
    prepared !== null && needsAnswer(prepared) ? (
      <>
        {act.tools}
        {mute}
      </>
    ) : (
      <>
        {mute}
        {act.tools}
      </>
    );
  return (
    <>
      {tools}
      {copy === "" ? null : <CopyButton value={copy} />}
    </>
  );
};

const usePreparation = ({
  prepared,
  preparing,
  canPrepare,
  onPrepare,
}: MailReply) => {
  const { t } = useLingui();
  if (prepared !== null || !canPrepare) {
    return { answers: [], busy: false, problem: undefined };
  }
  const busy = preparing.state === "busy";
  return {
    answers: busy
      ? []
      : [{ label: t`Prepare reply`, primary: true, onPress: onPrepare }],
    busy,
    problem: preparing.state === "failed" ? preparing.reason : undefined,
  };
};

const canSendAnyway = (refused: CardAct["refused"]) =>
  refused === "home.slot_taken" ||
  refused === "home.calendar_unread" ||
  refused === "home.times_changed";

/** The body of a mail that needs the person. */
export const HomeMailBody = ({
  bundled = false,
  act,
  item,
  reply,
  muteFull,
  onMute,
}: {
  act: CardAct;
  item: MailItem;
  bundled?: boolean;
  /** What was prepared for it, and what the person did to it. */
  reply: MailReply;
  /** True when the person already keeps 20 "Don't show me" topics. */
  muteFull: boolean;
  /** Asks core to add a rule for this entry to "Don't show me" and set the card aside. */
  onMute: () => void;
}) => {
  const { t } = useLingui();
  const heldId = useId();
  const { title, subject } = item;
  const { entry } = subject;
  const { prepared, work, onWork } = reply;
  const { choice, text, declines } = pickedOf(prepared, work);
  const uncertain = prepared !== null && work.uncertain === prepared.revision;
  const fileHold = useFileHold(reply.files);
  const held =
    useHeld({ item, prepared, text, refused: act.refused }) ?? fileHold;
  const attachmentIds = reply.files.flatMap(({ status }) =>
    status.state === "done" ? [status.attachmentId] : []
  );
  const send = async (anyway: boolean) => {
    if (
      prepared === null ||
      held !== undefined ||
      uncertain ||
      attachmentIds.length !== reply.files.length
    ) {
      return;
    }
    const { revision } = prepared;
    const refused = await act.settle(
      async (session) =>
        await session.home.sendReply({
          itemId: item.id,
          revision,
          body: text,
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          includeSignature: reply.includeSignature ?? false,
          declines,
          anyway,
        }),
      t`Sent your reply: ${title}`,
      "sent"
    );
    if (refused === "home.send_unknown") {
      onWork({ uncertain: revision });
    }
    if (refused === "home.thread_moved") {
      reply.onStale(revision);
    }
  };
  const preparation = usePreparation(reply);
  const sendState = {
    disabled: held !== undefined || uncertain,
    ...(held === undefined ? {} : { describedBy: heldId }),
  };
  const answers: Answer[] =
    prepared === null || !hasDraft(prepared)
      ? preparation.answers
      : [
          {
            label: t({ message: "Send", context: "sends a mail reply" }),
            primary: true,
            filled: true,
            ...sendState,
            onPress: () => {
              void send(false);
            },
          },
          ...(canSendAnyway(act.refused)
            ? [
                {
                  label: t`Send anyway`,
                  ...sendState,
                  onPress: () => {
                    void send(true);
                  },
                },
              ]
            : []),
          {
            label: work.editing ? t`Preview` : t`Edit`,
            onPress: () => {
              onWork({ choice, editing: !work.editing });
            },
          },
        ];
  const related = formatList(
    entry.related.flatMap(({ from, subject: about }) => about ?? from ?? [])
  );
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <MailDetails entry={entry} fallbackTitle={title} />
      {related === "" ? null : (
        <Text color="muted" size="sm">{t`Also covers ${related}`}</Text>
      )}
      {preparation.busy ? (
        <Text color="muted" size="sm">
          <Shimmer>{t`Preparing your reply…`}</Shimmer>
        </Text>
      ) : null}
      {prepared === null ? null : (
        <>
          <AnswerPart
            item={item}
            bundled={bundled}
            act={act}
            prepared={prepared}
            reply={reply}
          />
          <FollowUps act={act} item={item} prepared={prepared} />
        </>
      )}
      <HomeAnswers
        act={{
          ...act,
          problem:
            act.problem ??
            preparation.problem ??
            (uncertain ? codeText("home.send_unknown", "") : undefined),
          tools: (
            <>
              <AttachFiles
                reply={reply}
                sending={subject.sending === "on"}
                disabled={act.busy || uncertain}
              />
              <MailTools
                act={act}
                prepared={prepared}
                muteFull={muteFull}
                onMute={onMute}
                copy={subject.sending === "on" ? "" : text}
              />
            </>
          ),
        }}
        answers={answers}
        held={held === undefined ? undefined : { id: heldId, text: held }}
      />
    </div>
  );
};
