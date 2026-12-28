import type { HomePrepared } from "@grasp-os/shared/home-preferences";
import { hasDraft, needsAnswer } from "@grasp-os/shared/home-preferences";
import { hasUnresolvedPlaceholders } from "@grasp-os/shared/home-skills";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { BookOpen02Icon } from "@hugeicons/core-free-icons";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useId, useState } from "react";

import { ExactText } from "../../chat/approvals/held-writes.tsx";
import { withQuote } from "../../chat/composer/quote.ts";
import { useAskInChat } from "../../chat/global-chat.tsx";
import { Why } from "../../components/why-tooltip.tsx";
import { useCore } from "../../core/use-core.ts";
import { codeText } from "../../errors/error-words.ts";
import { formatList } from "../../format.ts";
import { giveToCore } from "../give-core.ts";
import type { CardAct } from "../home-card.tsx";
import type { HomeItem } from "../home-items.ts";
import { WriterNotes, WrittenBy } from "../home-writer.tsx";
import { layout, surface } from "../tray-styles.ts";
import { QuietActions } from "./mail-actions.tsx";
import type { MailSettle } from "./mail-actions.tsx";
import { Compose } from "./mail-compose.tsx";
import { useFileHold } from "./mail-files.tsx";
import { About } from "./mail-parts.tsx";
import { isMail, pickedOf } from "./mail-stack.ts";
import type { MailItem, MailReply } from "./mail-stack.ts";
import { whoGets } from "./mail-words.ts";
import { firstProblem } from "./recipients.ts";
import type { SentReply } from "./send-grace.ts";

// The body of a mail that needs the person: why it is here with the mail
// itself a press away, the reply prepared for it, to read, change and send
// without leaving Home, and under it what else can be done with the mail.
// Nothing goes out but by their press: Send waits, saying why, while an
// address isn't whole, a gap in [brackets] is left or nothing is written
// yet; what Grasp could do beside it in another app is shown with exactly
// what it would send, one button each. Core checks all of it again (core's
// home/send.ts).

const styles = stylex.create({
  // What follows the reply stands on the card's edge, a step apart.
  parts: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlockStart: space["3"],
  },
  // What the reply was written with, right under it.
  sources: {
    display: "flex",
    gap: space["2"],
    overflowWrap: "anywhere",
    paddingBlockStart: space["2"],
  },
  sourceIcon: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    height: font.textSmLine,
    color: colors.mutedForeground,
  },
  sourceNames: { minWidth: 0 },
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
 * What a mail card's chat button starts with: a question, for the person to
 * say what to change, under the mail, what it asks, and the reply as it
 * stands, all as one quote: those words are others', or a model's.
 */
export const useMailQuestion = (
  item: HomeItem,
  reply: MailReply | undefined
): { text: string; primary: boolean } | undefined => {
  const { t } = useLingui();
  if (!isMail(item) || reply === undefined) {
    return undefined;
  }
  const { entry } = item.subject;
  const { text } = pickedOf(reply.prepared, reply.work);
  return {
    primary: reply.prepared !== null && needsAnswer(reply.prepared),
    text: withQuote(
      text === "" ? t`Help me answer this mail.` : t`Help me adjust my reply.`,
      [entry.from, entry.subject ?? item.title]
        .filter((part) => part !== null)
        .join(" · "),
      entry.summary ?? undefined,
      reply.prepared?.ask ?? undefined,
      ...(text === "" ? [] : [t`This is my reply so far:`, text])
    ),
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
        data-home-acts=""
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
const useHeld = (
  item: MailItem,
  { files, people, prepared, work }: MailReply,
  refused: string | undefined
): string | undefined => {
  const { t } = useLingui();
  const fileHold = useFileHold(files);
  const { sending } = item.subject;
  const { text } = pickedOf(prepared, work);
  if (prepared === null || !hasDraft(prepared)) {
    return undefined;
  }
  if (sending === "off") {
    return codeText("home.sending_off", "");
  }
  if (sending === "none" || people === null) {
    return t`This mail can't be answered from Home. Answer it in your mailbox.`;
  }
  // It may have gone out: core never sends it again, so pressing once more does nothing.
  if (refused === "home.send_unknown" || work.uncertain === prepared.revision) {
    return codeText("home.send_unknown", "");
  }
  if (people.to.length === 0) {
    return t`Add someone to send it to first.`;
  }
  const wrong = firstProblem(people);
  if (wrong !== undefined) {
    const { address } = wrong;
    return wrong.problem.kind === "twice"
      ? t`${address} is on two lines. Remove it from one.`
      : t`“${address}” isn't a full address yet.`;
  }
  if (text.trim() === "") {
    return t`Write your message first.`;
  }
  return hasUnresolvedPlaceholders(text)
    ? codeText("home.placeholder_left", "")
    : fileHold;
};

/**
 * The signature the mail goes out with, read once it is included, so Copy
 * takes the mail as it goes out: undefined until it is read, null for none.
 */
const useSignature = (
  itemId: string,
  included: boolean
): string | null | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{ itemId: string; text: string | null }>();
  const wanted = included && read?.itemId !== itemId;
  useEffect(() => {
    let current = true;
    const load = async () => {
      if (!wanted) {
        return;
      }
      const given = await giveToCore(
        core,
        async (session) => await session.home.signature({ itemId })
      );
      if (current) {
        setRead({ itemId, text: given.went ? given.value : null });
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, itemId, wanted]);
  if (!included) {
    return null;
  }
  return read?.itemId === itemId ? read.text : undefined;
};

/** Copies the reply as it goes out, its signature under it. */
const CopyReply = ({
  itemId,
  text,
  signed,
}: {
  itemId: string;
  text: string;
  signed: boolean;
}) => {
  const { t } = useLingui();
  const signature = useSignature(itemId, signed);
  return (
    <CopyButton
      disabled={signature === undefined}
      onCopy={() => {
        if (signed && signature === null) {
          toast(t`Copied without your signature. It couldn't be read.`);
        }
      }}
      value={
        signature === undefined || signature === null
          ? text
          : `${text}\n\n${signature}`
      }
    />
  );
};

const canSendAnyway = (refused: CardAct["refused"]) =>
  refused === "home.slot_taken" ||
  refused === "home.calendar_unread" ||
  refused === "home.times_changed";

/** What there is to know before answering: what Grasp recommends or asks, that the conversation went on, and who joined it. */
const Notes = ({
  prepared,
  reply: { preparing, canPrepare, work, joined },
}: {
  prepared: HomePrepared | null;
  reply: MailReply;
}) => {
  const { t } = useLingui();
  if (prepared === null) {
    return canPrepare && preparing.state === "busy" ? (
      <Text color="muted" size="sm">
        <Shimmer>{t`Preparing your reply…`}</Shimmer>
      </Text>
    ) : null;
  }
  const changed =
    Object.keys(work.texts).length > 0 || work.people !== undefined;
  const people = formatList(joined);
  const { ask } = prepared;
  return (
    <>
      {prepared.recommendation === null ? null : (
        <Text size="sm">{prepared.recommendation}</Text>
      )}
      {prepared.ask === null ? null : (
        <Text size="sm">
          {prepared.writer === undefined ? prepared.ask : t`Still open: ${ask}`}
        </Text>
      )}
      {hasDraft(prepared) && changed && work.revision !== prepared.revision ? (
        <Text
          color="muted"
          size="sm"
        >{t`This conversation changed since you wrote your reply. Check it before you send it.`}</Text>
      ) : null}
      {hasDraft(prepared) && joined.length > 0 ? (
        <Text color="muted" size="sm">
          {work.people === undefined
            ? t`New in this conversation: ${people}. They get your reply too.`
            : t`New in this conversation: ${people}. Add them if they should get your reply.`}
        </Text>
      ) : null}
    </>
  );
};

/** What the company knows that the reply was written with, by name: the mail's writer had a say in what was looked up. */
const Sources = ({ sources }: Pick<HomePrepared, "sources">) => {
  const { t } = useLingui();
  return sources.length === 0 ? null : (
    <div {...stylex.props(styles.sources, layout.edge)}>
      <span {...stylex.props(visuallyHidden)}>{t`What it rests on`}</span>
      <span {...stylex.props(styles.sourceIcon)}>
        <Icon icon={BookOpen02Icon} />
      </span>
      <Text color="muted" size="sm" style={styles.sourceNames}>
        {formatList(sources)}
      </Text>
    </div>
  );
};

/** Send while there is a reply, else what comes before one: to prepare it, or to say more in the chat. */
const Answer = ({
  item,
  reply,
  busy,
  held,
  anyway,
  question,
  onSend,
}: {
  item: MailItem;
  reply: MailReply;
  busy: boolean;
  /** Why the reply waits. */
  held: string | undefined;
  /** Core refused it for something the person may let pass. */
  anyway: boolean;
  question: (() => void) | undefined;
  onSend: (anyway: boolean) => void;
}) => {
  const { t } = useLingui();
  const { canPrepare, onPrepare, prepared, preparing, work } = reply;
  if (prepared === null) {
    return canPrepare && preparing.state !== "busy" ? (
      <Button disabled={busy} onClick={onPrepare} size="sm">
        {t`Prepare reply`}
      </Button>
    ) : null;
  }
  if (!hasDraft(prepared)) {
    return question !== undefined && needsAnswer(prepared) ? (
      <Button disabled={busy} onClick={question} size="sm">
        {t`Answer in chat`}
      </Button>
    ) : null;
  }
  const { text } = pickedOf(prepared, work);
  const off = busy || held !== undefined;
  return (
    <>
      {/* Sends the reply; while it can't go out, it waits and says why. */}
      <Why why={held}>
        <Button
          data-home-acts=""
          disabled={off}
          focusableWhenDisabled
          onClick={() => {
            onSend(false);
          }}
          size="sm"
        >
          {t({ message: "Send", context: "sends a mail reply" })}
        </Button>
      </Why>
      {anyway ? (
        <Why why={held}>
          <Button
            data-home-acts=""
            disabled={off}
            focusableWhenDisabled
            onClick={() => {
              onSend(true);
            }}
            size="sm"
            variant="outline"
          >
            {t`Send anyway`}
          </Button>
        </Why>
      ) : null}
      {text.trim() === "" ? null : (
        <CopyReply
          itemId={item.id}
          signed={reply.includeSignature === true}
          text={text}
        />
      )}
    </>
  );
};

/** Why what was last asked didn't happen, for as long as it stands. */
const problemOf = (
  act: CardAct,
  { prepared, preparing, work }: MailReply
): string | undefined => {
  if (act.problem !== undefined) {
    return act.problem;
  }
  if (prepared === null) {
    return preparing.state === "failed" ? preparing.reason : undefined;
  }
  return work.uncertain === prepared.revision
    ? codeText("home.send_unknown", "")
    : undefined;
};

/** The body of a mail that needs the person. */
export const HomeMailBody = ({
  act,
  item,
  reply,
  settle,
  onSend,
}: {
  act: CardAct;
  item: MailItem;
  /** What was prepared for it, and what the person did to it. */
  reply: MailReply;
  /** The ways to settle it with no reply. */
  settle: MailSettle;
  onSend: (reply: SentReply) => void;
}) => {
  const ask = useAskInChat();
  const { entry } = item.subject;
  const { files, people, prepared, work } = reply;
  const { text, declines } = pickedOf(prepared, work);
  const draft = prepared !== null && hasDraft(prepared) ? prepared : undefined;
  const held = useHeld(item, reply, act.refused);
  const question = useMailQuestion(item, reply);
  const askInChat =
    ask === undefined || question === undefined
      ? undefined
      : () => {
          ask(question.text, item.title);
        };
  const send = (anyway: boolean) => {
    if (
      draft === undefined ||
      people === null ||
      held !== undefined ||
      act.busy
    ) {
      return;
    }
    const attachmentIds = files.flatMap(({ status }) =>
      status.state === "done" ? [status.attachmentId] : []
    );
    onSend({
      item,
      input: {
        itemId: item.id,
        revision: draft.revision,
        body: text,
        ...(reply.chosenPeople === undefined
          ? {}
          : { recipients: reply.chosenPeople }),
        ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
        includeSignature: reply.includeSignature ?? false,
        declines,
        anyway,
      },
      to: whoGets(people, { name: entry.from, address: draft.sender }),
    });
  };
  const problem = problemOf(act, reply);
  return (
    <>
      <About
        item={item}
        why={prepared?.whyContext ?? entry.summary ?? item.title}
      >
        <Notes prepared={prepared} reply={reply} />
      </About>
      {draft?.writer === undefined ? null : <WrittenBy writer={draft.writer} />}
      {draft === undefined ? null : (
        <div {...stylex.props(layout.stack, surface.inset)}>
          <Compose
            disabled={act.busy}
            item={item}
            onSend={() => {
              send(false);
            }}
            prepared={draft}
            reply={reply}
          />
        </div>
      )}
      {draft?.writer === undefined ? null : (
        <WriterNotes text={text} writer={draft.writer} written={draft.reply} />
      )}
      {prepared === null ? null : <Sources sources={prepared.sources} />}
      {prepared === null || prepared.followUps.length === 0 ? null : (
        <div {...stylex.props(styles.parts, layout.edge)}>
          <FollowUps act={act} item={item} prepared={prepared} />
        </div>
      )}
      <div {...stylex.props(layout.foot, draft === undefined && layout.ruled)}>
        <Answer
          anyway={canSendAnyway(act.refused)}
          busy={act.busy}
          held={held}
          item={item}
          onSend={send}
          question={askInChat}
          reply={reply}
        />
        <div data-home-acts="" {...stylex.props(layout.end)}>
          <QuietActions
            busy={act.busy}
            dismissLabel={entry.dismissLabel}
            onAsk={question?.primary === true ? undefined : askInChat}
            settle={settle}
          />
        </div>
      </div>
      {problem === undefined ? null : (
        <p
          role="alert"
          {...stylex.props(layout.under, layout.refused, layout.edge)}
        >
          {problem}
        </p>
      )}
    </>
  );
};
