import {
  mayAnswer,
  subjectFrom,
  twoAddressesIn,
} from "@grasp-os/shared/pasted-mail";
import type { Card as DraftCard, Mailbox } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { messageScrollerVars } from "@grasp-os/ui/components/message-scroller.stylex";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon, Icon } from "@grasp-os/ui/lib/icons";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { copyTextLater } from "../copy.ts";
import type { Session } from "../core.ts";
import { codeOf, codeText } from "../error-words.ts";
import { formatDay, formatList, formatPrice } from "../format.ts";
import { layout, surface } from "../home/home-mail-styles.ts";
import { useTakesFocus } from "../home/use-takes-focus.ts";
import { useMinute } from "../use-minute.ts";
import { Why } from "../why-tooltip.tsx";
import { addedNumbers } from "./added-numbers.ts";
import { askedFor, beforeOf, useAnew } from "./begun.ts";
import { useCopied, useNoText } from "./draft-words.ts";
import { fileKinds, problemWithFiles, readFiles } from "./files.ts";
import { Going } from "./going.tsx";
import { ofTeammate, useKept } from "./kept.ts";
import { look } from "./look-styles.ts";
import type { Look } from "./look.ts";
import { NoMailbox, Send, useMailing, useWhom } from "./mailing.tsx";
import type { Mailing } from "./mailing.tsx";
import { isLocked, messageIn, wholeOf } from "./message.ts";
import type { Message } from "./message.ts";
import {
  answersIn,
  OpenQuestions,
  questionsIn,
  rulesOn,
} from "./open-questions.tsx";
import type { Answered } from "./open-questions.tsx";
import { Failed, PriceColumns } from "./parts.tsx";
import {
  filesNamed,
  hasPrices,
  isOutdated,
  listsToReplace,
  needsOtherWords,
  priceTrouble,
} from "./price-trouble.ts";
import type { PriceRow, Trouble } from "./price-trouble.ts";
import { ReplyField } from "./reply-field.tsx";
import { SendLines } from "./send-lines.tsx";
import { Sources } from "./sources.tsx";
import { tellDesks } from "./sync.ts";
import { copiedOf, settledWords, wordsIn } from "./undo-draft.ts";
import type { Copied, Words } from "./undo-draft.ts";
import { useAsk } from "./use-ask.ts";
import { useJustCopied } from "./use-just-copied.ts";

// A draft that waits to be checked. What is copied is what is on screen,
// and the person's own words stay theirs: through a refresh that fails, a
// redraft and a walk about Grasp, until they are used or let go of.

const styles = stylex.create({
  notes: { gap: space["1"], paddingBlockEnd: space["3"] },
  rests: { paddingBlockStart: space["3"], paddingBlockEnd: space["1"] },
  // In a chat, what can be done with a draft, and what is said of that, stay in
  // sight for as long as any of it is: a phone has no room for all of both. Its
  // ground has the card's own corners.
  stays: {
    position: "sticky",
    insetBlockEnd: messageScrollerVars.foot,
    zIndex: 1,
    borderEndStartRadius: radius.lg,
    borderEndEndRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // What is done with it wraps in its own room, and putting it away keeps the
  // end of the first line; on a phone they are one row that wraps, which that ends.
  foot: {
    alignItems: "flex-start",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
  },
  does: {
    display: { default: "flex", [media.maxSm]: "contents" },
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
  },
  wide: { display: { default: "inline", [media.maxSm]: "none" } },
  narrow: {
    display: { default: "none", [media.maxSm]: "inline-flex" },
    marginInlineStart: "auto",
  },
  under: { paddingBlockEnd: space["3"] },
  why: { display: "block", paddingBlockEnd: space["3"] },
  // Said where there is no pointer to rest on the button for it.
  touch: { display: { default: "none", [media.pointerCoarse]: "block" } },
  change: { paddingBlockStart: space["3"] },
});

/** Who wrote it, for how it is spoken of. */
export interface Writer {
  name: string;
  look: Look;
  /** Asleep: nothing can be copied or written anew. */
  paused?: boolean;
}

export interface Checked {
  card: DraftCard;
  writer: Writer;
  you: string;
  /** In its chat, the person asked something that isn't answered yet and may change it: Send waits, or the old text goes. */
  asked?: boolean;
  put: (card: DraftCard) => void;
  /** It was finished or dismissed here, or an undo brought it back. */
  onSettled: (card: DraftCard) => void;
  /** Where the request is written again, when that isn't here: to there. */
  onAnew?: () => void;
  /** Said here that it is to go or went, or that it isn't: focus goes where what comes next is. */
  pressed: "sent" | "undone" | undefined;
  onPressed: (pressed: "sent" | "undone") => void;
}

/** A quote that has none of its prices: its words are all there is to copy. */
const hasNoPrices = ({ failure, block, body }: DraftCard): boolean =>
  failure === "prices" && block === "" && body !== null;

/** Rows of a price list, each with its price: "Oak desk (€450)". */
const pricesOf = (rows: readonly PriceRow[]): string =>
  formatList(
    rows.map(
      ({ item, currency, amount }) =>
        `${item} (${formatPrice(amount, currency)})`
    )
  );

/** Why a quote has no total, a line for each thing that would help. */
const usePriceNotes = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const trouble = priceTrouble(card);
  if (trouble === undefined) {
    return [];
  }
  const { missing, several, twice, unclear, unnamed, clash, noList } = trouble;
  const notes: string[] = [];
  if (missing.length > 0) {
    const items = formatList(missing);
    notes.push(
      noList
        ? t`No price found for: ${items}`
        : t`No row in the price list fits: ${items}`
    );
  }
  for (const { asked, rows } of several) {
    const items = pricesOf(rows);
    notes.push(
      t`More than one row fits “${asked}”: ${items}. Name the product as the price list does.`
    );
  }
  for (const rows of twice) {
    const items = pricesOf(rows);
    notes.push(
      t`The same product is in your prices more than once: ${items}. Use a list that has it once.`
    );
  }
  if (unclear.length > 0) {
    const items = formatList(unclear);
    notes.push(
      t`It isn’t clear how many to quote: ${items}. Name each product once, with the number right before it.`
    );
  }
  if (unnamed) {
    notes.push(
      t`${name} can’t tell what to quote and how many. Put the number right before each product, such as “12 oak desks”.`
    );
  }
  if (clash.length > 0) {
    const items = pricesOf(clash);
    notes.push(
      t`These prices don’t go together: ${items}. Keep one price for each product, all in one currency.`
    );
  }
  if (trouble.unreadable.length > 0) {
    const files = formatList(trouble.unreadable);
    notes.push(
      t`The prices in ${files} aren’t clear. Check each line, and write an amount such as 1,234 as 1234 or 1,234.00.`
    );
  }
  // Something of the customer's is no reason beside a list that is one.
  if (
    trouble.without.length > 0 &&
    trouble.unreadable.length + missing.length === 0
  ) {
    const files = formatList(trouble.without);
    notes.push(t`No prices could be read from ${files}.`);
  }
  if (missing.length === 0 && noList) {
    notes.push(t`There is no price list to quote from yet.`);
  }
  return notes;
};

/** What stands in the text that the company never gave the Soul. */
const useFactNotes = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const shownFor = (why: DraftCard["notes"][number]["why"]) =>
    card.notes.flatMap((note) => (note.why === why ? [note.shown] : []));
  const nowhere = shownFor("nowhere");
  const outsider = shownFor("outsider");
  const notes: string[] = [];
  if (nowhere.length > 0) {
    const items = formatList(nowhere);
    notes.push(
      t`Not in anything ${name} was given: ${items}. Check it before you use it.`
    );
  }
  if (outsider.length > 0) {
    const items = formatList(outsider);
    notes.push(
      t`Only someone outside your company says this: ${items}. Check it before you use it.`
    );
  }
  for (const sentence of shownFor("done")) {
    notes.push(
      t`It says “${sentence}”. ${name} only writes, so make sure that really happened.`
    );
  }
  return notes;
};

/** Whether what it still needs is asked, each with a place to answer: it can be written again with that. Not once it was approved without. */
const canAnswer = ({ missing, actions, body, delivery }: DraftCard): boolean =>
  missing !== null &&
  body !== null &&
  delivery === undefined &&
  actions.includes("redraft");

/** What it was written without, unless that is asked (`canAnswer`). */
const useLacks = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const { missing, reasons, noReplyReason, failure, unmatched, sources } = card;
  if (missing !== null) {
    return canAnswer(card)
      ? []
      : [
          t`${name} still needs: ${missing}`,
          ...rulesOn(sources).map(
            (words) => t`Your company has this about it: “${words}”`
          ),
        ];
  }
  return reasons.includes("missing") &&
    noReplyReason === null &&
    failure === null &&
    unmatched.length === 0
    ? [t`${name} found nothing in your company about this. Check the facts.`]
    : [];
};

/** What the person has to know of it before they use it, a line each. */
const useNotes = (card: DraftCard, name: string): string[] => {
  const { t } = useLingui();
  const { noReplyReason, reasons, failure, failureCode, lines } = card;
  const { timesUntil, slots } = card;
  const lacks = useLacks(card, name);
  const factNotes = useFactNotes(card, name);
  const priceNotes = usePriceNotes(card, name);
  const noText = useNoText(card);
  const notes: string[] = [];
  if (noReplyReason !== null) {
    notes.push(t`Nobody is waiting for an answer. ${noReplyReason}`);
  }
  notes.push(...lacks, ...factNotes);
  if (failure === "writing") {
    notes.push(t`${name} couldn’t write this one.`);
    const why = codeText(failureCode, "");
    if (why !== "") {
      notes.push(why);
    }
  }
  notes.push(...priceNotes);
  if (hasNoPrices(card)) {
    notes.push(t`If you copy it now, there are no prices in it.`);
  }
  if (noText !== undefined) {
    notes.push(noText);
  }
  if (reasons.includes("changed")) {
    notes.push(t`Something changed since this was written. Redraft it first.`);
  }
  // Of a quote's prices, what is in doubt is said above.
  if (reasons.includes("conflict") && failure !== "prices") {
    notes.push(t`Two sources disagree. Check which one is right.`);
  }
  if (reasons.includes("availability")) {
    notes.push(
      t`The calendar couldn’t be checked, so there are no times in it.`
    );
  }
  if (reasons.includes("lookup")) {
    notes.push(
      t`This couldn’t be looked up in your apps. Check the facts yourself.`
    );
  }
  // Asked for a day after that, there are no times in it.
  if (timesUntil !== null && slots.length === 0) {
    const date = formatDay(timesUntil);
    notes.push(t`${name} can suggest times up to ${date}.`);
  }
  for (const { asked, item, quantity } of lines) {
    // Never broken apart at the end of a line.
    const times = `×\u00A0${quantity}`;
    notes.push(t`Read “${asked}” as ${item} ${times}`);
  }
  return [...new Set(notes)];
};

/** What should be different, asked as Redraft is pressed. */
const Change = ({
  name,
  busy,
  instruction,
  onWrite,
  onRedraft,
  onCancel,
}: {
  name: string;
  busy: boolean;
  instruction: string;
  onWrite: (instruction: string) => void;
  onRedraft: (instruction: string) => void;
  onCancel: () => void;
}) => {
  const { t } = useLingui();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) {
          onRedraft(instruction.trim());
        }
      }}
      {...stylex.props(look.stack, fadeIn)}
    >
      <div {...stylex.props(layout.edge, styles.change)}>
        <Input
          aria-label={t`What should change?`}
          autoComplete="off"
          autoFocus
          maxLength={1000}
          onValueChange={onWrite}
          placeholder={t`What should change?`}
          readOnly={busy}
          value={instruction}
        />
      </div>
      <div {...stylex.props(layout.foot, styles.foot)}>
        <Button
          disabled={busy}
          focusableWhenDisabled
          size="sm"
          status={busy ? "loading" : "idle"}
          type="submit"
        >
          {instruction.trim() === "" ? (
            <Trans>Write it again</Trans>
          ) : (
            <Trans>Tell {name}</Trans>
          )}
        </Button>
        <Button disabled={busy} onClick={onCancel} size="sm" variant="ghost">
          <Trans>Cancel</Trans>
        </Button>
      </div>
    </form>
  );
};

/** Why it can't be copied although its text is there; undefined when it can. */
const useHeld = (
  { actions, reasons, noReplyReason }: DraftCard,
  text: string,
  { name, paused }: Writer,
  asked: boolean
): string | undefined => {
  const { t } = useLingui();
  if (asked) {
    // The same words as on Send (mailing.tsx).
    const soul = name;
    return t`One moment, ${soul} is still busy with your last message.`;
  }
  if (actions.includes("copyDraft")) {
    return text.trim() === "" ? t`There is no text to copy.` : undefined;
  }
  if (paused === true) {
    return t`${name} is paused. Wake ${name} up first.`;
  }
  if (noReplyReason !== null) {
    return t`There is nothing to copy: nobody is waiting for an answer.`;
  }
  // Awake, and still not its to write: the address is outside the company.
  if (!actions.includes("redraft") && reasons.includes("outside")) {
    return t`${name} may not write to people outside the company. Its owner can change that.`;
  }
  return t`This can’t be copied now. Redraft it first.`;
};

/** Someone else copied it last, so a second answer may be on its way. */
const copiedByOther = (
  { copied }: Pick<DraftCard, "copied">,
  you: string
): boolean => copied !== null && copied.by.userId !== you;

/** What can be done with a draft that is to be checked, and what the person made of it so far. */
const useChecking = ({
  card,
  writer,
  you,
  asked: waiting,
  put,
  onSettled,
  onPressed,
}: Checked) => {
  const { t } = useLingui();
  const { ask, busy, failed, say, taken } = useAsk();
  const [kept, setKept] = useKept<Words>(wordsIn(card));
  const [, setAside] = useKept<Words>(settledWords(card));
  const { teammateId, generation, draftId, revision, body, block } = card;
  const { to, sayTo } = useWhom(card);
  const written = messageIn(card);
  const { fixed } = written;
  const [copied, setCopied] = useKept<Copied>(copiedOf(card));
  const [justCopied, setJustCopied] = useJustCopied(draftId);
  /** Someone else copied it, and what is done about that is being asked: before this person did or sends it, or just as they did. */
  const [doubles, setDoubles] = useState<"before" | "meanwhile" | "sending">();
  const [sending, setSending] = useState(false);
  /** What should change, while that is asked: none when it isn't. */
  const [asks, setAsks] = useKept<string>(
    ofTeammate(teammateId, `redraft ${draftId}`)
  );
  const [answers, setAnswers] = useKept<Answered>(answersIn(card));
  /** Once it is settled nothing needs what they began to have it written anew with: an undo finds it, and leaving asks nothing. */
  const setAsideAsks = () => {
    setAsks(asks, true);
    setAnswers(answers, true);
  };
  const key = { teammateId, generation, draftId, revision };
  const { subject, text } = kept?.revision === revision ? kept : written;
  /** What the person made of it: written here just now, or approved before and not sent. */
  const own =
    kept?.revision === revision ||
    (card.edit !== undefined && card.edit.copied !== true)
      ? { subject, text, revision, to }
      : undefined;
  const held = useHeld(card, text, writer, waiting === true);
  const wasCopied =
    copied?.revision === revision &&
    copied.text === text &&
    copied.block === block;
  const others = copiedByOther(card, you);
  /** Does `work`; null once someone else copied it in the meantime, whom the person is then asked about. */
  const orAsk = async <T,>(
    session: Session,
    when: NonNullable<typeof doubles>,
    work: () => Promise<T>
  ): Promise<T | null> => {
    try {
      return await work();
    } catch (error) {
      if (codeOf(error) !== "teammate.copied_by_other") {
        throw error;
      }
      const now = await session.teammates.draft({
        teammateId,
        generation,
        draftId,
      });
      put(now);
      // Copied by this person elsewhere: they may have sent it from there.
      if (when === "sending" && !copiedByOther(now, you)) {
        throw error;
      }
      setDoubles(when);
      return null;
    }
  };
  /** `twice`: the person knows that someone else copied it too. */
  const copy = async (twice = false) => {
    if (held !== undefined || taken()) {
      return;
    }
    if (others && !twice) {
      setDoubles("before");
      return;
    }
    setDoubles(undefined);
    const seenCopy = card.copied?.at ?? null;
    const asked = ask(
      async (session) =>
        await orAsk(
          session,
          "before",
          async () =>
            await session.teammates.copyDraft({ ...key, seenCopy, body: text })
        )
    );
    const whole = (given: { text: string }) =>
      fixed === block ? given.text : wholeOf({ text, fixed });
    // Nothing said is nothing copied: what was on the clipboard stays, and `failed` says why.
    const wrote = await copyTextLater(
      (async () => {
        const given = await asked;
        if (!given) {
          throw new TypeError("Not copied.");
        }
        return whole(given);
      })()
    );
    const authorized = await asked;
    if (!authorized) {
      // Someone else may have sent it: what it is by now is read.
      void tellDesks();
      return;
    }
    if (!wrote) {
      say(t`Copying didn’t work. Select the text and copy it yourself.`);
      return;
    }
    setCopied({ text, block, revision, to }, true);
    setJustCopied(true);
    if (own !== undefined) {
      setKept(own, true);
    }
    // Only now is it copied, for everyone who checks it.
    const told = await ask(
      async (session) =>
        await orAsk(
          session,
          "meanwhile",
          async () =>
            await session.teammates.confirmCopy({
              ...key,
              seenCopy: authorized.seenCopy,
              text: whole(authorized),
            })
        )
    );
    if (told === null) {
      // It is on two clipboards now: who sends it comes first.
      setJustCopied(false);
    } else if (told === undefined) {
      say(
        t`It is copied, but others who check this can’t see that yet. Copy it again in a moment.`
      );
    } else {
      put(told);
    }
    // Refused, somebody else may be sending it right now: that is read.
    void tellDesks();
  };
  const settle = async (how: "dismissDraft" | "finishDraft") => {
    const settled = await ask(async (session) =>
      how === "finishDraft"
        ? await session.teammates.finishDraft({
            ...key,
            seenCopy: card.copied?.at ?? null,
          })
        : await session.teammates.dismissDraft(key)
    );
    if (settled !== undefined) {
      setKept(undefined);
      setAside(own, true);
      setAsideAsks();
      put(settled);
      onSettled(settled);
      void tellDesks();
    }
  };
  /** Has core send what stands here from `mailbox`, once the time to undo it is over; `twice` as for a copy. */
  const send = async (mailbox: Mailbox, twice = false) => {
    if (taken() || to === null) {
      return;
    }
    if (others && !twice) {
      setDoubles("sending");
      return;
    }
    setDoubles(undefined);
    const { connectionId, from, signature } = mailbox;
    setSending(true);
    const queued = await ask(
      async (session) =>
        await orAsk(
          session,
          "sending",
          async () =>
            await session.teammates.approveSend({
              ...key,
              seenCopy: card.copied?.at ?? null,
              connectionId,
              from,
              to: to.trim(),
              subject,
              text: wholeOf({ text, fixed }),
              signature,
            })
        ),
      {
        "teammate.conflict": t`This changed just now. Read it again before you send it.`,
      }
    );
    setSending(false);
    if (queued !== undefined && queued !== null) {
      // Core has the words now, and gives them back with an undo.
      setKept(undefined);
      setAsideAsks();
      onPressed("sent");
      put(queued);
    }
    // Refused, or cut off before core's answer came: what it is by now is read, never sent again.
    void tellDesks();
  };
  const write = (next: Pick<Message, "subject" | "text">) => {
    setKept(
      next.text === written.text && next.subject === written.subject
        ? undefined
        : { ...next, revision, to }
    );
  };
  /** Has it written again; what the person wrote is let go of, and still a press away. */
  const redraft = async ({
    instruction,
    files,
    instead = [],
  }: {
    instruction?: string;
    files?: readonly File[];
    /** Where the files stand, of those with it, that these take the place of. */
    instead?: readonly number[];
  }): Promise<boolean> => {
    const next = await ask(
      async (session) =>
        await session.teammates.redraft({
          ...key,
          ...(instruction === undefined || instruction === ""
            ? {}
            : { instruction }),
          ...(files === undefined
            ? {}
            : { files: await readFiles(files), removeFiles: [...instead] }),
        })
    );
    if (next === undefined) {
      return false;
    }
    // Keep the person's own copied edit across a redraft after a reload too, never a colleague's.
    const mine =
      own ??
      (card.edit?.copied === true && card.copied?.by.userId === you
        ? { subject, text, revision, to }
        : undefined);
    if (mine !== undefined) {
      setKept(mine, true);
    }
    setCopied(undefined);
    setAsks(undefined);
    // Written again another way: what they answered is there if it asks again, and leaving asks nothing.
    setAnswers(answers, true);
    put(next);
    void tellDesks();
    return true;
  };
  return {
    busy,
    failed,
    say,
    subject,
    text,
    /** What stands under the words and isn't written in. */
    fixed,
    held,
    /** What stands here was copied here, now or before. */
    wasCopied,
    /** It was this moment, and is what would be pasted. */
    onClipboard: wasCopied && justCopied,
    /** What was copied, here or by someone else, isn't what stands here. */
    isBehind: own !== undefined && !wasCopied && card.copied !== null,
    copy,
    /** Someone else copied it, and whether to copy it as well is asked. */
    doubles: others ? doubles : undefined,
    leaveIt: () => {
      setDoubles(undefined);
    },
    settle,
    redraft,
    asks,
    /** Asks what should change, kept as it is written. */
    ask: (next: string) => {
      setAsks(next, next.trim() === "");
    },
    unask: () => {
      setAsks(undefined);
    },
    to,
    sayTo,
    send,
    /** On its way to core. */
    sending,
    write,
    /** Puts back what the person wrote before it was written again. */
    restore:
      kept === undefined || kept.revision === revision || body === null
        ? undefined
        : () => {
            write(kept);
          },
  };
};
type Doing = ReturnType<typeof useChecking>;

/** What stands here now is what was copied last, by whomever, and can be sent as it is: what is left is to say so. */
const isUsed = (
  card: DraftCard,
  you: string,
  {
    wasCopied,
    text,
    fixed,
    held,
  }: Pick<Doing, "fixed" | "held" | "text" | "wasCopied">
): boolean => {
  const { copied, reasons, body, block, edit } = card;
  const same =
    (wasCopied && !copiedByOther(card, you)) ||
    (copied?.edited === false && text === body && fixed === block) ||
    (copied?.edited === true &&
      edit?.copied === true &&
      text === messageIn(card).text);
  return (
    copied !== null &&
    same &&
    held === undefined &&
    !isOutdated({ reasons }) &&
    !hasNoPrices(card)
  );
};

/** Why a reply that was approved wasn't sent, once that is known. */
const useRefused = ({ delivery }: DraftCard): string | undefined => {
  const { t } = useLingui();
  if (delivery?.state !== "refused") {
    return undefined;
  }
  // Said of whoever approved it, who may do less than who reads this.
  if (delivery.code === "teammate.forbidden") {
    return t`This wasn’t sent.`;
  }
  const why = codeText(delivery.code, "");
  return delivery.code === "teammate.send_refused"
    ? why
    : t`This wasn’t sent. ${why}`;
};

/** What there is to know before the text is read: why it wasn't sent, who copied it, and what it still needs. */
const Notes = ({
  card,
  name,
  you,
  doing: { wasCopied, onClipboard, isBehind },
}: {
  card: DraftCard;
  name: string;
  you: string;
  doing: Doing;
}) => {
  const { t } = useLingui();
  const now = useMinute();
  const copiedBy = useCopied();
  const notes = useNotes(card, name);
  const refused = useRefused(card);
  // What someone else copied is always said: the customer may have it.
  let who = copiedBy(card, you, now);
  if (wasCopied && !copiedByOther(card, you)) {
    who = onClipboard ? undefined : t`You copied this earlier.`;
  } else if (who === undefined && card.copiedEdited === true) {
    who = t`An edited version was copied. Its wording isn’t kept.`;
  }
  return notes.length === 0 &&
    who === undefined &&
    refused === undefined &&
    !isBehind ? null : (
    <div {...stylex.props(look.stack, layout.edge, styles.notes)}>
      <Failed why={refused} />
      {who === undefined ? null : (
        <Text as="p" color="muted" size="sm">
          {who}
        </Text>
      )}
      {isBehind ? (
        <Text as="p" size="sm">
          {t`Your changes haven’t been copied.`}
        </Text>
      ) : null}
      {notes.map((note) => (
        <Text as="p" key={note} size="sm">
          {note}
        </Text>
      ))}
    </div>
  );
};

/** Where nobody can tell whom a mail's answer goes to, as it asks for it elsewhere or stands under words that may be anyone's: says so, and takes an address with a press. None is chosen for the person. */
const Whom = ({
  card,
  doing: { busy, to, sayTo, subject, text, write },
  ours,
}: {
  card: DraftCard;
  doing: Doing;
  /** The person's own mailboxes, none until they are read: whose mail is no customer's is told by them, so no sender is offered before. */
  ours: readonly Mailbox[];
}) => {
  const both = card.to === null ? twoAddressesIn(card.task) : [];
  const [from, replyTo] = both;
  const offered =
    card.to === null && ours.length > 0
      ? mayAnswer(
          card.task,
          ours.map((mailbox) => mailbox.from)
        )
      : undefined;
  const addresses = offered === undefined ? both : [offered.to];
  /** What stands over that mail: a customer's "Can you match this offer?" over a rival's, and only the person knows whose words they are. */
  const over = subjectFrom(card.task);
  return addresses.length === 0 ? null : (
    <div {...stylex.props(look.stack, layout.edge, styles.notes)}>
      <Text as="p" size="sm">
        {offered === undefined ? (
          <Trans>
            This mail came from {from}, but asks for the answer at {replyTo}.
            Where should it go?
          </Trans>
        ) : (
          <Trans>Should this go to whoever sent the mail under “{over}”?</Trans>
        )}
      </Text>
      <div {...stylex.props(styles.does)}>
        {addresses.map((address) => (
          <Button
            aria-pressed={
              to === address &&
              (offered === undefined || subject === offered.subject)
            }
            disabled={busy}
            key={address}
            onClick={() => {
              sayTo(address);
              if (offered !== undefined) {
                write({ subject: offered.subject, text });
              }
            }}
            size="sm"
            variant="outline"
          >
            {address}
          </Button>
        ))}
      </div>
    </div>
  );
};

/** What the text rests on: its sources, and the numbers in it that are the person's own. */
const Rests = ({
  card: { sources, body, block, task },
  name,
  text,
}: {
  card: DraftCard;
  name: string;
  text: string;
}) => {
  const added = addedNumbers(text, [body ?? "", block, task]);
  const numbers = formatList(added);
  return (
    <>
      {sources.length === 0 ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Sources sources={sources} />
        </div>
      )}
      {added.length === 0 ? null : (
        <div {...stylex.props(layout.edge, styles.rests)}>
          <Text as="p" color="muted" size="sm">
            {plural(added.length, {
              one: `You added a number ${name} didn’t have: ${numbers}`,
              other: `You added numbers ${name} didn’t have: ${numbers}`,
            })}
          </Text>
        </div>
      )}
    </>
  );
};

/** Has the same request written again with another price list: in place of the ones that are no use, else beside what it has. */
const AddPrices = ({
  card,
  doing: { busy, say, redraft },
  trouble,
}: {
  card: DraftCard;
  doing: Doing;
  trouble: Trouble;
}) => {
  const { t } = useLingui();
  const picker = useRef<HTMLInputElement>(null);
  const useless = listsToReplace(card, trouble);
  const another = hasPrices(card) ? (
    <Trans>Add another price list</Trans>
  ) : (
    <Trans>Add a price list</Trans>
  );
  return (
    <>
      <Button
        disabled={busy}
        focusableWhenDisabled
        onClick={() => {
          picker.current?.click();
        }}
        size="sm"
      >
        {useless.length > 0 ? <Trans>Use another price list</Trans> : another}
      </Button>
      <input
        accept={fileKinds}
        aria-label={t`Price list`}
        hidden
        onChange={({ currentTarget }) => {
          const files = [...(currentTarget.files ?? [])];
          currentTarget.value = "";
          const problem = problemWithFiles(files);
          if (problem !== undefined) {
            say(problem);
          } else if (files.length > 0) {
            // A newer one takes the place of its namesake too.
            const namesakes = filesNamed(
              card,
              files.map(({ name }) => name)
            );
            void redraft({
              files,
              instead: [...new Set([...useless, ...namesakes])],
            });
          }
        }}
        ref={picker}
        type="file"
      />
    </>
  );
};

/** Says it is done; offered once the text was copied, by anyone, now or before. */
const Finish = ({
  doing: { busy, settle },
  quiet = false,
}: {
  doing: Doing;
  /** What was copied isn't what stands here. */
  quiet?: boolean;
}) => (
  <Button
    disabled={busy}
    focusableWhenDisabled
    onClick={() => {
      void settle("finishDraft");
    }}
    size="sm"
    variant={quiet ? "ghost" : "default"}
  >
    <Trans>Done</Trans>
  </Button>
);

/** Has it written again: at once where there is nothing to say about it, else asked what should change. */
const Again = ({
  card: { failure, body },
  doing: { busy, redraft },
  onChange,
}: {
  card: DraftCard;
  doing: Doing;
  onChange: () => void;
}) => (
  <Button
    disabled={busy}
    focusableWhenDisabled
    onClick={() => {
      if (failure === "writing" || body === null) {
        void redraft({});
      } else {
        onChange();
      }
    }}
    size="sm"
    variant={failure === "writing" ? "default" : "ghost"}
  >
    {failure === "writing" ? <Trans>Try again</Trans> : <Trans>Redraft</Trans>}
  </Button>
);

/** Puts it away unused: in words where there is room for them, by its mark on a phone. */
const Dismiss = ({ doing: { busy, settle } }: { doing: Doing }) => {
  const { t } = useLingui();
  const words = t({ message: "Dismiss", context: "a draft nobody will use" });
  const away = () => {
    void settle("dismissDraft");
  };
  return (
    <>
      <span {...stylex.props(styles.wide)}>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={away}
          size="sm"
          variant="ghost"
        >
          {words}
        </Button>
      </span>
      <span {...stylex.props(styles.narrow)}>
        <Button
          aria-label={words}
          disabled={busy}
          focusableWhenDisabled
          onClick={away}
          size="icon-sm"
          tooltip={words}
          variant="ghost"
        >
          <Icon icon={ArchiveIcon} />
        </Button>
      </span>
    </>
  );
};

/** What the button that copies says: what it would put on the clipboard. */
const CopyWords = ({
  card,
  again,
}: {
  card: DraftCard;
  /** It was copied here before. */
  again: boolean;
}) => {
  if (hasNoPrices(card)) {
    return <Trans>Copy text only</Trans>;
  }
  return again ? <Trans>Copy again</Trans> : <Trans>Copy</Trans>;
};

/** Asks it again in better words, in this one's place: what was asked of a draft never changes under it. */
const AskBetter = ({
  card,
  busy,
  onAnew,
}: Pick<Checked, "card" | "onAnew"> & { busy: boolean }) => {
  const { begin } = useAnew(beforeOf(card));
  return (
    <Button
      disabled={busy}
      focusableWhenDisabled
      onClick={() => {
        begin(askedFor(card));
        onAnew?.();
      }}
      size="sm"
    >
      <Trans>Change the request</Trans>
    </Button>
  );
};

/** What would give a quote its total: other prices, or other words. */
const ForTotal = ({
  card,
  doing,
  onAnew,
  trouble,
}: Pick<Checked, "card" | "onAnew"> & { doing: Doing; trouble: Trouble }) =>
  needsOtherWords(trouble) ? (
    <AskBetter busy={doing.busy} card={card} onAnew={onAnew} />
  ) : (
    <AddPrices card={card} doing={doing} trouble={trouble} />
  );

/** Asks before a second person copies it, or who sends it once both did, in the place of what can be done with it. */
const Twice = ({
  card: { copied },
  doing: { busy, copy, held, leaveIt, doubles },
  mailing,
}: {
  card: DraftCard;
  doing: Doing;
  mailing: Mailing | undefined;
}) => {
  const name = copied?.by.name ?? "";
  const both = doubles === "meanwhile";
  const sends = doubles === "sending";
  const waits = sends ? mailing?.held : held;
  const anyway = sends ? (
    <Trans>Send anyway</Trans>
  ) : (
    <Trans>Copy anyway</Trans>
  );
  return (
    <div {...stylex.props(look.stack, fadeIn)}>
      <div {...stylex.props(layout.edge, styles.change)}>
        <Text as="p" size="sm">
          {both ? (
            <Trans>
              {name} copied this just before you. Who sends it? If you both do,
              the customer gets two answers.
            </Trans>
          ) : (
            <Trans>
              {name} copied this already. If you both send it, the customer gets
              two answers.
            </Trans>
          )}
        </Text>
      </div>
      <div {...stylex.props(layout.foot, styles.foot)}>
        <Why why={waits}>
          <Button
            disabled={
              busy || waits !== undefined || (sends && mailing === undefined)
            }
            focusableWhenDisabled
            onClick={() => {
              if (sends) {
                mailing?.send(true);
              } else {
                void copy(true);
              }
            }}
            size="sm"
            variant="outline"
          >
            {both ? <Trans>I’ll send it</Trans> : anyway}
          </Button>
        </Why>
        <Button
          autoFocus
          disabled={busy}
          onClick={leaveIt}
          size="sm"
          variant="ghost"
        >
          {both ? <Trans>{name} sends it</Trans> : <Trans>Cancel</Trans>}
        </Button>
      </div>
    </div>
  );
};

const Answers = ({
  card,
  doing,
  mailing,
  onAnew,
  you,
}: Pick<Checked, "card" | "onAnew" | "you"> & {
  doing: Doing;
  mailing: Mailing | undefined;
}) => {
  const { actions, body, copied } = card;
  const { busy, held, wasCopied, copy, restore, ask } = doing;
  const finishes = copied !== null && actions.includes("finishDraft");
  const used = isUsed(card, you, doing);
  const redrafts = actions.includes("redraft");
  const trouble = redrafts ? priceTrouble(card) : undefined;
  // Written again as it was asked, it would be no clearer.
  const pricesFirst = trouble !== undefined;
  const usedFirst = finishes && used;
  return (
    <div {...stylex.props(layout.foot, styles.foot)}>
      <div {...stylex.props(styles.does)}>
        {usedFirst ? <Finish doing={doing} /> : null}
        {mailing === undefined ? null : (
          <Send doing={doing} mailing={mailing} quiet={usedFirst} />
        )}
        {trouble === undefined ? null : (
          <ForTotal
            card={card}
            doing={doing}
            onAnew={onAnew}
            trouble={trouble}
          />
        )}
        {body === null ? null : (
          <Why why={held}>
            <Button
              disabled={held !== undefined || busy}
              focusableWhenDisabled
              onClick={() => {
                void copy();
              }}
              size="sm"
              variant={
                usedFirst || pricesFirst || mailing !== undefined
                  ? "outline"
                  : "default"
              }
            >
              <CopyWords again={wasCopied} card={card} />
            </Button>
          </Why>
        )}
        {finishes && !used ? <Finish doing={doing} quiet /> : null}
        {redrafts && !pricesFirst ? (
          <Again
            card={card}
            doing={doing}
            onChange={() => {
              ask("");
            }}
          />
        ) : null}
        {restore === undefined ? null : (
          <Button disabled={busy} onClick={restore} size="sm" variant="ghost">
            <Trans>Put my text back</Trans>
          </Button>
        )}
      </div>
      {actions.includes("dismissDraft") ? <Dismiss doing={doing} /> : null}
    </div>
  );
};

/** That it was copied just now, and whom it is for. */
const CopiedFor = ({ card }: { card: DraftCard }) => {
  const { to } = card;
  const bare = hasNoPrices(card);
  if (to === null) {
    return bare ? (
      <Trans>Copied without prices.</Trans>
    ) : (
      <Trans>Copied.</Trans>
    );
  }
  return bare ? (
    <Trans>Copied for {to}, without prices.</Trans>
  ) : (
    <Trans>Copied for {to}.</Trans>
  );
};

/** What is said under the actions: that it was copied, why it can't be sent or copied, or why something was refused. */
const Under = ({
  card,
  doing,
  boxes: { goes, mailing, without },
  asked,
}: {
  card: DraftCard;
  doing: Doing;
  boxes: ReturnType<typeof useMailing>;
  asked: boolean;
}) => {
  const { onClipboard, failed } = doing;
  const held = mailing?.held ?? doing.held;
  // What the person can mend is said to everybody; that it is only a moment, not.
  const isTheirs = mailing?.held !== undefined && !asked;
  const trouble = priceTrouble(card);
  const lists =
    trouble !== undefined &&
    (trouble.unreadable.length > 0 || !needsOtherWords(trouble));
  return (
    <div {...stylex.props(layout.edge)}>
      {held === undefined || card.body === null ? null : (
        <span {...stylex.props(styles.why, !isTheirs && styles.touch)}>
          <Text as="span" color="muted" size="sm">
            {held}
          </Text>
        </span>
      )}
      {lists && card.actions.includes("redraft") ? (
        <div {...stylex.props(styles.under)}>
          <PriceColumns />
        </div>
      ) : null}
      <output>
        {onClipboard && doing.failed === undefined ? (
          <div {...stylex.props(styles.under)}>
            <Text as="p" color="muted" size="sm">
              <CopiedFor card={card} />
            </Text>
          </div>
        ) : null}
      </output>
      {failed === undefined ? null : (
        <div {...stylex.props(styles.under)}>
          <Failed why={failed} />
        </div>
      )}
      {goes && without !== undefined ? (
        <div {...stylex.props(styles.under)}>
          <NoMailbox why={without} />
        </div>
      ) : null}
    </div>
  );
};

/** Says to the chat what room `foot` takes, which stays at its foot: more words or buttons, and on a phone more lines of them, would cover the line being written. */
const takesRoom = (foot: HTMLElement | null) => {
  const chat = foot?.closest<HTMLElement>("[data-slot='message-scroller']");
  if (!foot || !chat) {
    return nothing;
  }
  const sizes = new ResizeObserver(() => {
    const feet = chat.querySelectorAll<HTMLElement>("[data-stays-at-foot]");
    const most = Math.max(...[...feet].map((each) => each.offsetHeight));
    chat.style.setProperty("--foot-room", `${most}px`);
  });
  sizes.observe(foot);
  return () => {
    sizes.disconnect();
  };
};

/** A draft to check: what it still needs, its text to write in, and what can be done with it. Approved, the way it goes. */
export const Checking = (checked: Checked) => {
  const { card, writer, you, onAnew, put, onSettled, pressed, onPressed } =
    checked;
  const { t } = useLingui();
  const doing = useChecking(checked);
  const { name } = writer;
  const boxes = useMailing(
    card,
    doing,
    checked.asked === true ? name : undefined
  );
  const { mailing } = boxes;
  const { busy, subject, text, fixed, asks, ask, unask } = doing;
  // Taken back, or refused: on from the line that said it was on its way.
  const reply = useTakesFocus<HTMLDivElement>(
    pressed !== undefined && !isLocked(card),
    { left: true }
  );
  const { delivery } = card;
  if (delivery !== undefined && isLocked(card)) {
    return (
      <Going
        card={card}
        delivery={delivery}
        onSettled={onSettled}
        pressed={pressed === "sent"}
        put={(next) => {
          onPressed(isLocked(next) ? "sent" : "undone");
          put(next);
        }}
        soul={name}
        you={you}
      />
    );
  }
  const readOnly = busy || !card.actions.includes("copyDraft");
  return (
    <>
      {canAnswer(card) ? (
        <OpenQuestions
          busy={busy}
          draftId={card.draftId}
          name={name}
          onAnswer={async (instruction) => await doing.redraft({ instruction })}
          questions={questionsIn(card.missing)}
          sources={card.sources}
          teammateId={card.teammateId}
        />
      ) : null}
      {mailing === undefined ? null : (
        <Whom card={card} doing={doing} ours={boxes.mailboxes} />
      )}
      <Notes card={card} doing={doing} name={name} you={you} />
      {card.body === null ? null : (
        <div
          ref={reply}
          tabIndex={-1}
          {...stylex.props(layout.stack, layout.landing, surface.inset)}
        >
          <div {...stylex.props(surface.block, surface.outgoing)}>
            {mailing === undefined ? null : (
              <SendLines
                mailbox={boxes.mailbox}
                mailboxes={boxes.mailboxes}
                onMailbox={(next) => {
                  boxes.choose(next);
                }}
                onSubject={(next) => {
                  doing.write({ subject: next, text });
                }}
                onTo={(next) => {
                  doing.sayTo(next);
                }}
                readOnly={readOnly}
                reading={mailing.reading}
                subject={subject}
                to={card.to === null ? (doing.to ?? "") : undefined}
              />
            )}
            <ReplyField
              fixed={fixed === "" ? undefined : fixed}
              label={t`The reply`}
              onSend={() => {
                if (mailing === undefined) {
                  void doing.copy();
                } else {
                  mailing.send();
                }
              }}
              onWrite={(next) => {
                doing.write({ subject, text: next });
              }}
              readOnly={readOnly}
              signature={
                mailing === undefined ? undefined : boxes.mailbox?.signature
              }
              text={text}
            />
          </div>
        </div>
      )}
      <Rests card={card} name={name} text={text} />
      <div
        data-stays-at-foot=""
        ref={takesRoom}
        {...stylex.props(surface.raised, styles.stays)}
      >
        {doing.doubles === undefined ? null : (
          <Twice card={card} doing={doing} mailing={mailing} />
        )}
        {doing.doubles !== undefined || asks !== undefined ? null : (
          <Answers
            card={card}
            doing={doing}
            mailing={mailing}
            onAnew={onAnew}
            you={you}
          />
        )}
        {doing.doubles !== undefined || asks === undefined ? null : (
          <Change
            busy={busy}
            instruction={asks}
            name={name}
            onCancel={unask}
            onRedraft={(next) => {
              void doing.redraft({ instruction: next });
            }}
            onWrite={ask}
          />
        )}
        <Under
          asked={checked.asked === true}
          boxes={boxes}
          card={card}
          doing={doing}
        />
      </div>
    </>
  );
};
